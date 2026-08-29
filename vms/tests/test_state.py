import logging
import secrets
import uuid
from typing import Any, NoReturn

import pytest_asyncio
from eth_account import Account
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from web3.types import RPCEndpoint

from app import chain as real_chain
from app.config import settings
from app.deps import get_contract
from app.main import app
from app.models import Decision, Motion, MotionStatus, RosterCommitment
from tests.auth_helpers import bearer, service_token


class _SpyContract:
    def __init__(self) -> None:
        self.touched = False

    @property
    def functions(self) -> NoReturn:
        self.touched = True
        raise AssertionError("chain touched on a sealed motion")


class _DeadCall:
    async def call(self) -> NoReturn:
        raise ConnectionError("rpc down")


class _DeadFunction:
    def commitments(self, subject_id: bytes, kind: int) -> _DeadCall:
        return _DeadCall()


class _DeadContract:
    functions = _DeadFunction()


def _payload(motion_id: uuid.UUID) -> dict[str, Any]:
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    return {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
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
async def drained_wallet(chain):
    acc = Account.from_key(settings.anchor_wallet_private_key)
    before = await chain.eth.get_balance(acc.address)
    await chain.provider.make_request("anvil_setBalance", [acc.address, "0x0"])
    try:
        yield
    finally:
        await chain.provider.make_request(
            "anvil_setBalance", [acc.address, hex(before)]
        )


async def test_sealed_motion_on_chain_null(
    chain, db_session: AsyncSession, auth_keys, client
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
    client, chain, monkeypatch, auth_keys
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    real_commit = real_chain.commit

    async def die_before_broadcast(*args, **kwargs):
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 503

    # It is safe to use arbitrary bytes here, because there is no stored root
    # for a motion in `ancoring` and with no proof row.
    await real_commit(
        chain,
        app.state.contract,
        motion_id,
        real_chain.Kind.ROSTER_ROOT,
        secrets.token_bytes(32),
        settings.anchor_wallet_private_key,
        settings.chain_id,
        nonce_lock=app.state.nonce_lock,
    )

    r2 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))

    assert r2.status_code == 200
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is True


async def test_replay_reads_logs_from_the_configured_deploy_block(
    client, chain, db_session, monkeypatch, auth_keys
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    tip = await chain.eth.get_block_number()
    await chain.provider.make_request(RPCEndpoint("anvil_mine"), [1])

    await db_session.execute(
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
        == "local root matches on-chain root but no Committed log found"
    )


async def test_crash_between_broadcast_and_proof_recovers(
    client, chain, monkeypatch, db_session, auth_keys
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    real_commit = real_chain.commit

    async def anchor_end_die(*args, **kwargs):
        await real_commit(*args, **kwargs)
        raise RuntimeError("crash after broadcast, before proof row")

    monkeypatch.setattr(real_chain, "commit", anchor_end_die)

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 200

    row = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert row and row.anchored_tx == r1.json()["tx_hash"]


async def test_anchoring_motion_with_nothing_on_chain(
    client, chain, monkeypatch, auth_keys
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    async def die_before_broadcast(*args, **kwargs):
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


async def test_sealing_motion_with_nothing_on_chain(
    client, chain, monkeypatch, auth_keys
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    async def die_before_broadcast(*args, **kwargs):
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


async def test_rpc_raises_during_anchoring(chain, monkeypatch, client, auth_keys):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)

    async def die_before_broadcast(*args, **kwargs):
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)
    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r1.status_code == 503

    app.dependency_overrides[get_contract] = _DeadContract

    r2 = await client.get(f"/motions/{motion_id!s}", headers=bearer(service_token()))
    assert r2.status_code == 200
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is None


async def test_open_motion(chain, client, auth_keys, db_session: AsyncSession):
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
    chain, monkeypatch, client, auth_keys, db_session
):
    motion_id = uuid.uuid4()
    payload = _payload(motion_id)
    tx_hash = secrets.token_bytes(32)

    async def swallow_broadcast(*args, **kwargs):
        return tx_hash

    async def reverted_receipt(*args, **kwargs):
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


async def test_anchor_insufficient_funds(
    chain, client, auth_keys, drained_wallet, caplog, db_session: AsyncSession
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
