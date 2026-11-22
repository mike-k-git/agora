import asyncio
import json
import logging
import secrets
import uuid
from collections.abc import AsyncIterator, Callable
from typing import NoReturn, cast

import pytest
import pytest_asyncio
from eth_account import Account
from eth_account.signers.local import LocalAccount
from fastapi import status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import RPCEndpoint

from app import chain as real_chain
from app.config import settings
from app.deps import get_contract
from app.main import app
from app.models import Decision, Motion, MotionStatus, RosterCommitment
from tests.conftest import LEAK_MARKERS, DeadContract
from tests.driver import Driver
from tests.fault_chain import Faults


class _SpyContract:
    def __init__(self) -> None:
        self.touched: bool = False

    @property
    def functions(self) -> NoReturn:
        self.touched = True
        raise AssertionError("chain touched on a sealed motion")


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
async def test_sealed_motion_on_chain_null(db_session: AsyncSession, api: Driver):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    _ = await api.seal(motion_id)
    decisions = (
        await db_session.scalars(
            select(Decision).where(Decision.motion_id == motion_id)
        )
    ).all()
    assert len(decisions) == 1
    spy = _SpyContract()
    app.dependency_overrides[get_contract] = lambda: spy
    r3 = await api.state(motion_id)
    assert r3.json()["motion_status"] == MotionStatus.sealed
    assert r3.json()["anchored_tx"] == decisions[0].anchored_tx
    assert r3.json()["on_chain"] is None
    assert spy.touched is False


async def test_anchoring_motion_without_proof_row(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    faults: Faults,
):
    faults.broadcast_fails()
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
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
    r2 = await api.state(motion_id)
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is True


async def test_local_commitment_does_not_match_on_chain(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = uuid.uuid4()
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
    r1 = await api.open(motion_id, expect=status.HTTP_409_CONFLICT)
    assert r1.json()["detail"] == "local commitment does not match on-chain commitment"


async def test_replay_reads_logs_from_the_configured_deploy_block(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    tip = await chain.eth.get_block_number()
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [1])
    _ = await db_session.execute(
        delete(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    await db_session.commit()
    monkeypatch.setattr(settings, "anchor_deploy_block", tip + 1)
    r2 = await api.open(motion_id, expect=status.HTTP_500_INTERNAL_SERVER_ERROR)
    assert (
        r2.json()["detail"]
        == "local commitment matches on-chain commitment but no Committed log found"
    )


@pytest.mark.usefixtures("chain")
async def test_crash_between_broadcast_and_proof_recovers(
    api: Driver,
    db_session: AsyncSession,
    faults: Faults,
):
    faults.lost_receipt()
    motion_id = uuid.uuid4()
    r1 = await api.open(motion_id)
    row = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert row and row.anchored_tx == r1.json()["tx_hash"]


@pytest.mark.usefixtures("chain")
async def test_anchoring_motion_with_nothing_on_chain(api: Driver, faults: Faults):
    faults.broadcast_fails()
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    r2 = await api.state(motion_id)
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is False


@pytest.mark.usefixtures("chain")
async def test_sealing_motion_with_nothing_on_chain(api: Driver, faults: Faults):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    faults.broadcast_fails()
    _ = await api.seal(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    r3 = await api.state(motion_id)
    assert r3.json()["motion_status"] == MotionStatus.sealing
    assert r3.json()["anchored_tx"] is None
    assert r3.json()["on_chain"] is False
    app.dependency_overrides[get_contract] = DeadContract
    r4 = await api.state(motion_id)
    assert r4.json()["motion_status"] == MotionStatus.sealing
    assert r4.json()["anchored_tx"] is None
    assert r4.json()["on_chain"] is None


@pytest.mark.usefixtures("chain")
async def test_rpc_raises_during_anchoring(
    api: Driver,
    faults: Faults,
):
    faults.broadcast_fails()
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    app.dependency_overrides[get_contract] = DeadContract
    r2 = await api.state(motion_id)
    assert r2.json()["motion_status"] == MotionStatus.anchoring
    assert r2.json()["anchored_tx"] is None
    assert r2.json()["on_chain"] is None


@pytest.mark.usefixtures("chain")
async def test_open_motion(api: Driver, db_session: AsyncSession):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    roster_commitment = (
        await db_session.scalars(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
    ).all()
    assert len(roster_commitment) == 1
    r2 = await api.state(motion_id)
    assert r2.json()["motion_status"] == MotionStatus.open
    assert r2.json()["anchored_tx"] == roster_commitment[0].anchored_tx
    assert r2.json()["on_chain"] is None


async def test_anchor_transaction_reverted(
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
    api: Driver,
    db_session: AsyncSession,
):
    motion_id = uuid.uuid4()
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
    r1 = await api.open(motion_id, expect=status.HTTP_500_INTERNAL_SERVER_ERROR)
    assert r1.json()["detail"] == "anchor transaction reverted"
    motion = await db_session.get(Motion, motion_id, populate_existing=True)
    assert motion and motion.motion_status == MotionStatus.anchoring


@pytest.mark.usefixtures("drained_wallet")
async def test_anchor_insufficient_funds(
    api: Driver,
    caplog: pytest.LogCaptureFixture,
    db_session: AsyncSession,
):
    motion_id = uuid.uuid4()
    r = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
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
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    await _wait_like_fuji(monkeypatch, chain)
    motion_id = uuid.uuid4()
    r1 = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    state = await api.state(motion_id)
    assert state.json()["motion_status"] == MotionStatus.anchoring
    assert state.json()["anchored_tx"] is None
    assert state.json()["on_chain"] is True
    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert roster_commitment is None
    await _mine_past_finality(chain)
    r2 = await api.open(motion_id)
    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert (
        roster_commitment is not None
        and roster_commitment.anchored_tx == r2.json()["tx_hash"]
    )
    state = await api.state(motion_id)
    assert state.json()["motion_status"] == MotionStatus.open
    assert state.json()["anchored_tx"] == r2.json()["tx_hash"]


async def test_seal_waits_for_the_finalized_anchor(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    await _wait_like_fuji(monkeypatch, chain)

    r1 = await api.seal(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'sealing'"
    state = await api.state(motion_id)
    assert state.json()["motion_status"] == MotionStatus.sealing
    assert state.json()["anchored_tx"] is None
    assert state.json()["on_chain"] is True
    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is None
    await _mine_past_finality(chain)
    r2 = await api.seal(motion_id)
    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is not None and decision.anchored_tx == r2.json()["tx_hash"]
    state = await api.state(motion_id)
    assert state.json()["motion_status"] == MotionStatus.sealed
    assert state.json()["anchored_tx"] == r2.json()["tx_hash"]


async def test_adoption_waits_for_the_finalized_anchor(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    faults: Faults,
):
    faults.lost_receipt()
    await _wait_like_fuji(monkeypatch, chain)
    motion_id = uuid.uuid4()
    r1 = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    assert r1.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"
    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert roster_commitment is None
    await _mine_past_finality(chain)
    _ = await api.open(motion_id)


async def test_the_missing_log_names_the_deploy_block(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    tip = await chain.eth.get_block_number()
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [1])
    _ = await db_session.execute(
        delete(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    await db_session.commit()
    monkeypatch.setattr(settings, "anchor_deploy_block", tip + 1)
    r2 = await api.open(motion_id, expect=status.HTTP_500_INTERNAL_SERVER_ERROR)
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
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    await _wait_like_fuji(monkeypatch, chain)
    _kill_the_finality_read(monkeypatch)
    motion_id = uuid.uuid4()
    r1 = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    assert r1.json()["detail"] == "chain_unavailable"
    assert "not final after" not in caplog.text
    assert (
        f"chain unavailable during anchoring, motion {motion_id} is in 'anchoring'"
        in caplog.text
    )
    roster_commitment = await db_session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )
    assert roster_commitment is None


async def test_seal_a_failed_finality_read_returns_503(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    await _wait_like_fuji(monkeypatch, chain)
    _kill_the_finality_read(monkeypatch)
    r2 = await api.seal(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    assert r2.json()["detail"] == "chain_unavailable"
    assert "not final after" not in caplog.text
    assert (
        f"chain unavailable during anchoring, motion {motion_id} is in 'sealing'"
        in caplog.text
    )
    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )
    assert decision is None


async def test_state_logs_the_category_of_a_failed_chain_read(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
    leaky_node: tuple[str, str],
    json_lines: Callable[[], list[dict[str, str]]],
    caplog: pytest.LogCaptureFixture,
):
    url, category = leaky_node
    monkeypatch.setattr(chain.provider, "endpoint_uri", url)
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    caplog.clear()
    r = await api.state(motion_id)
    assert r.json()["on_chain"] is None
    lines = json_lines()
    matches = filter(lambda log: log["msg"].startswith("chain read failed"), lines)
    [line] = matches
    assert line["msg"] == f"chain read failed for motion {motion_id}: {category}"
    assert "err" not in line
    found = [m for m in LEAK_MARKERS if m in json.dumps(lines)]
    assert found == []
