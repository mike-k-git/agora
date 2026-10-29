import asyncio
import logging
import secrets
import uuid
from collections.abc import AsyncIterator
from typing import NoReturn, cast

import pytest
import pytest_asyncio
from eth_account import Account
from eth_account.signers.local import LocalAccount
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import RPCEndpoint

from app import chain as real_chain
from app.config import settings
from app.deps import get_contract
from app.main import app
from app.models import Decision, Motion, MotionStatus, QuorumBasis, RosterCommitment
from tests.auth_helpers import bearer, service_token
from tests.conftest import DeadContract, commit_stub
from tests.payloads import MotionPayload


class _SpyContract:
    def __init__(self) -> None:
        self.touched: bool = False

    @property
    def functions(self) -> NoReturn:
        self.touched = True
        raise AssertionError("chain touched on a sealed motion")


def _payload(motion_id: uuid.UUID) -> MotionPayload:
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    return {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": "1.0000",
            },
        ],
    }


@pytest_asyncio.fixture
async def drained_wallet(chain: AsyncWeb3[AsyncHTTPProvider]) -> AsyncIterator[None]:
    acc = cast(LocalAccount, Account.from_key(settings.anchor_wallet_private_key))
    before = await chain.eth.get_balance(acc.address)
    _ = await chain.provider.make_request("anvil_setBalance", [acc.address, "0x0"])
    try:
        yield
    finally:
        _ = await chain.provider.make_request(
            "anvil_setBalance", [acc.address, hex(before)]
        )


@pytest.mark.usefixtures("chain")
async def test_sealed_motion_on_chain_null(
    db_session: AsyncSession, client: AsyncClient
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    r2 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )

    assert r2.status_code == 200

    decisions = (
        await db_session.scalars(
            select(Decision).where(Decision.motion_id == motion_id)
        )
    ).all()

    assert len(decisions) == 1

    spy = _SpyContract()
    app.dependency_overrides[get_contract] = lambda: spy

    r3 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))

    assert r3.status_code == 200
    assert r3.json()["motion_status"] == MotionStatus.sealed
    assert r3.json()["anchored_tx"] == decisions[0].anchored_tx
    assert r3.json()["on_chain"] is None
    assert spy.touched is False


async def test_anchoring_motion_without_proof_row(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    monkeypatch: pytest.MonkeyPatch,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    real_commit: real_chain.Commit = real_chain.commit

    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 503

    # It is safe to use arbitrary bytes here, because there is no stored root
    # for a motion in `ancoring` and with no proof row.
    _ = await real_commit(
        chain,
        contract,
        motion_id,
        real_chain.Kind.ROSTER_ROOT,
        secrets.token_bytes(32),
        settings.anchor_wallet_private_key,
        settings.chain_id,
        nonce_lock=cast(asyncio.Lock, app.state.nonce_lock),
    )

    r2 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))

    assert r2.status_code == 200
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is True


async def test_local_commitment_does_not_match_on_chain(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    # It is safe to use arbitrary bytes here, because there is no stored root
    # for a motion in `ancoring` and with no proof row.
    _ = await real_chain.commit(
        chain,
        contract,
        motion_id,
        real_chain.Kind.ROSTER_ROOT,
        secrets.token_bytes(32),
        settings.anchor_wallet_private_key,
        settings.chain_id,
        nonce_lock=cast(asyncio.Lock, app.state.nonce_lock),
    )

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_409_CONFLICT
    assert r1.json()["detail"] == "local commitment does not match on-chain commitment"


async def test_replay_reads_logs_from_the_configured_deploy_block(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    tip = await chain.eth.get_block_number()
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [1])

    _ = await db_session.execute(
        delete(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    await db_session.commit()

    monkeypatch.setattr(settings, "anchor_deploy_block", tip + 1)

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 500
    assert (
        r2.json()["detail"]
        == "local commitment matches on-chain commitment but no Committed log found"
    )


@pytest.mark.usefixtures("chain")
async def test_crash_between_broadcast_and_proof_recovers(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    db_session: AsyncSession,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_and_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ):
        _ = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        raise RuntimeError("crash after broadcast, before proof row")

    monkeypatch.setattr(real_chain, "commit", anchor_and_die)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    row = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert row and row.anchored_tx == r1.json()["tx_hash"]


@pytest.mark.usefixtures("chain")
async def test_anchoring_motion_with_nothing_on_chain(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 503

    r2 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))

    assert r2.status_code == 200
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is False


@pytest.mark.usefixtures("chain")
async def test_sealing_motion_with_nothing_on_chain(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    r2 = await client.post(
        f"/motions/{motion_id!s}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == 503

    r3 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))
    assert r3.status_code == 200
    assert r3.json()["motion_status"] == MotionStatus.sealing
    assert r3.json()["anchored_tx"] is None
    assert r3.json()["on_chain"] is False

    app.dependency_overrides[get_contract] = DeadContract

    r4 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))
    assert r4.status_code == 200
    assert r4.json()["motion_status"] == MotionStatus.sealing
    assert r4.json()["anchored_tx"] is None
    assert r4.json()["on_chain"] is None


@pytest.mark.usefixtures("chain")
async def test_rpc_raises_during_anchoring(
    monkeypatch: pytest.MonkeyPatch, client: AsyncClient
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)
    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 503

    app.dependency_overrides[get_contract] = DeadContract

    r2 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))
    assert r2.status_code == 200
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is None


@pytest.mark.usefixtures("chain")
async def test_open_motion(client: AsyncClient, db_session: AsyncSession):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    roster_commitment = (
        await db_session.scalars(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
    ).all()

    assert len(roster_commitment) == 1

    r2 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))

    assert r2.status_code == 200
    assert r2.json()["motion_status"] == MotionStatus.open
    assert r2.json()["anchored_tx"] == roster_commitment[0].anchored_tx
    assert r2.json()["on_chain"] is None


async def test_anchor_transaction_reverted(
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
    client: AsyncClient,
    db_session: AsyncSession,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    tx_hash = secrets.token_bytes(32)

    async def swallow_broadcast(*args: object, **kwargs: object):
        _ = args
        _ = kwargs
        return tx_hash

    async def reverted_receipt(*args: object, **kwargs: object):
        _ = args
        _ = kwargs
        return {"status": 0, "transactionHash": tx_hash}

    monkeypatch.setattr(chain.eth, "send_raw_transaction", swallow_broadcast)
    monkeypatch.setattr(chain.eth, "wait_for_transaction_receipt", reverted_receipt)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 500
    assert r1.json()["detail"] == "anchor transaction reverted"

    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion and motion.motion_status == MotionStatus.anchoring


@pytest.mark.usefixtures("drained_wallet")
async def test_anchor_insufficient_funds(
    client: AsyncClient,
    caplog: pytest.LogCaptureFixture,
    db_session: AsyncSession,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == 503
    assert (
        r.json()["detail"]
        == "anchor wallet has insufficient funds, motion is in 'anchoring'"
    )
    critical = [rec for rec in caplog.records if rec.levelno == logging.CRITICAL]
    assert len(critical) == 1
    assert (
        critical[0].getMessage()
        == f"anchor wallet has insufficient funds, motion {motion_id} is in 'anchoring'"
    )

    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion and motion.motion_status == MotionStatus.anchoring


async def _wait_like_fuji(
    monkeypatch: pytest.MonkeyPatch, chain: AsyncWeb3[AsyncHTTPProvider]
):
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [64])
    monkeypatch.setattr(real_chain, "CHAINS_WITHOUT_FINALITY", set[int]())
    monkeypatch.setattr(real_chain, "FINALITY_TIMEOUT_SECONDS", 2)
    monkeypatch.setattr(real_chain, "FINALITY_POLL_SECONDS", 0.1)


async def _mine_past_finality(chain: AsyncWeb3[AsyncHTTPProvider]):
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [64])


async def test_open_waits_for_the_finalized_anchor(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    await _wait_like_fuji(monkeypatch, chain)

    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    state = await client.get(f"/motions/{motion_id}", headers=bearer(service_token()))
    assert state.status_code == status.HTTP_200_OK
    assert state.json()["motion_status"] == MotionStatus.anchoring
    assert state.json()["anchored_tx"] is None
    assert state.json()["on_chain"] is True

    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert roster_commitment is None

    await _mine_past_finality(chain)

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert (
        roster_commitment is not None
        and roster_commitment.anchored_tx == r2.json()["tx_hash"]
    )

    state = await client.get(f"/motions/{motion_id}", headers=bearer(service_token()))
    assert state.status_code == status.HTTP_200_OK
    assert state.json()["motion_status"] == MotionStatus.open
    assert state.json()["anchored_tx"] == r2.json()["tx_hash"]


async def test_seal_waits_for_the_finalized_anchor(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    opened = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert opened.status_code == status.HTTP_200_OK

    await _wait_like_fuji(monkeypatch, chain)

    r1 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'sealing'"

    state = await client.get(f"/motions/{motion_id}", headers=bearer(service_token()))
    assert state.status_code == status.HTTP_200_OK
    assert state.json()["motion_status"] == MotionStatus.sealing
    assert state.json()["anchored_tx"] is None
    assert state.json()["on_chain"] is True

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is None

    await _mine_past_finality(chain)

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is not None and decision.anchored_tx == r2.json()["tx_hash"]

    state = await client.get(f"/motions/{motion_id}", headers=bearer(service_token()))
    assert state.status_code == status.HTTP_200_OK
    assert state.json()["motion_status"] == MotionStatus.sealed
    assert state.json()["anchored_tx"] == r2.json()["tx_hash"]


async def test_adoption_waits_for_the_finalized_anchor(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_then_die(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> NoReturn:
        _ = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        raise RuntimeError("receipt lost")

    monkeypatch.setattr(real_chain, "commit", anchor_then_die)

    await _wait_like_fuji(monkeypatch, chain)

    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert roster_commitment is None

    await _mine_past_finality(chain)

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK


async def test_the_missing_log_names_the_deploy_block(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    tip = await chain.eth.get_block_number()
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [1])

    _ = await db_session.execute(
        delete(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    await db_session.commit()

    monkeypatch.setattr(settings, "anchor_deploy_block", tip + 1)

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == 500
    assert (
        r2.json()["detail"]
        == "local commitment matches on-chain commitment but no Committed log found"
    )
    assert f"motion {motion_id}, ANCHOR_DEPLOY_BLOCK: {tip + 1}" in caplog.text


def _kill_the_finality_read(monkeypatch: pytest.MonkeyPatch):
    real_wait = real_chain.wait_until_final

    async def wait_on_a_dead_node(
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        commitment: bytes,
    ) -> bool:
        _ = contract
        return await real_wait(
            cast(AsyncContract, cast(object, DeadContract())),
            motion_id,
            kind,
            commitment,
        )

    monkeypatch.setattr(real_chain, "wait_until_final", wait_on_a_dead_node)


async def test_open_a_failed_finality_read_returns_503(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    await _wait_like_fuji(monkeypatch, chain)
    _kill_the_finality_read(monkeypatch)

    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    assert "not final after" not in caplog.text
    assert (
        f"anchoring did not complete, motion {motion_id} is in 'anchoring'"
        in caplog.text
    )

    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert roster_commitment is None


async def test_seal_a_failed_finality_read_returns_503(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_200_OK

    await _wait_like_fuji(monkeypatch, chain)
    _kill_the_finality_read(monkeypatch)

    r2 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r2.json()["detail"] == "chain_unavailable"
    assert "not final after" not in caplog.text
    assert (
        f"anchoring did not complete, motion {motion_id} is in 'sealing'" in caplog.text
    )

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is None
