import asyncio
import dataclasses
import secrets
import uuid
from typing import cast

import pytest
import pytest_asyncio
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import RPCEndpoint

from app.chain import Kind, committed_logs
from app.deps import get_chain
from app.lifecycle import (
    CancelledDuringAnchoring,
    ChainUnavailable,
    CommitmentMismatch,
    Incomplete,
    InsufficientFunds,
    LogMissing,
    NotAnchored,
    ProofRowMismatch,
    Reverted,
    WrongChain,
    anchor_and_record,
)
from app.main import app
from app.models import Motion, MotionStatus, RosterCommitment
from app.queries import LockUnavailable
from tests.conftest import MakeMotion
from tests.fault_chain import FaultChain, Faults


@pytest_asyncio.fixture
async def script(
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
) -> tuple[Faults, FaultChain]:
    inner = get_chain(chain, contract, cast(asyncio.Lock, app.state.nonce_lock))
    faults = Faults(sessionmaker_factory)
    return faults, FaultChain(inner, faults)


async def anchor(
    session: AsyncSession,
    motion: Motion,
    fault_chain: FaultChain,
    *,
    value: bytes,
    broadcast: bool = True,
) -> str:
    motion_id = motion.id
    return await anchor_and_record(
        session=session,
        chain=fault_chain,
        motion=motion,
        kind=Kind.ROSTER_ROOT,
        commitment=value,
        build_proof=lambda tx: RosterCommitment(
            motion_id=motion_id,
            merkle_root=value.hex(),
            signature="",
            anchored_tx=tx,
            preimage_version=1,
        ),
        broadcast=broadcast,
    )


async def proof(session: AsyncSession, motion_id: uuid.UUID) -> RosterCommitment | None:
    return await session.scalar(
        select(RosterCommitment)
        .where(RosterCommitment.motion_id == motion_id)
        .execution_options(populate_existing=True)
    )


async def test_a_first_anchor_records(
    db_session: AsyncSession,
    contract: AsyncContract,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    value = secrets.token_bytes(32)
    tx = await anchor(db_session, motion, fault_chain, value=value)
    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion.id)
    )
    assert motion_status == MotionStatus.open
    assert faults.commits == [value]
    logs = await committed_logs(contract, motion.id, from_block=0)
    assert len(logs) == 1
    p = await proof(db_session, motion.id)
    assert p is not None
    assert p.anchored_tx == logs[0]["transactionHash"].hex()
    assert tx == logs[0]["transactionHash"].hex()


async def test_an_equal_anchor_is_adopted(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    value = secrets.token_bytes(32)
    sent = await fault_chain.inner.commit(motion.id, Kind.ROSTER_ROOT, value)
    tx = await anchor(db_session, motion, fault_chain, value=value)
    assert faults.commits == []
    assert tx == sent
    p = await proof(db_session, motion.id)
    assert p is not None
    assert p.anchored_tx == sent


async def test_another_value_on_chain(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    value = secrets.token_bytes(32)
    _ = await fault_chain.inner.commit(
        motion.id, Kind.ROSTER_ROOT, secrets.token_bytes(32)
    )
    with pytest.raises(CommitmentMismatch):
        _ = await anchor(db_session, motion, fault_chain, value=value)
    assert faults.commits == []
    assert await proof(db_session, motion.id) is None
    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion.id)
    )
    assert motion_status == MotionStatus.anchoring


async def test_no_broadcast_on_an_empty_slot(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(NotAnchored):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
            broadcast=False,
        )
    assert faults.commits == []


async def test_a_failed_send(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    faults.broadcast_fails()
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    value = secrets.token_bytes(32)
    with pytest.raises(Incomplete) as exc:
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=value,
        )
    assert exc.value.status is MotionStatus.anchoring
    assert faults.commits == [value]
    p = await proof(db_session, motion.id)
    assert p is None


async def test_a_lost_receipt(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    contract: AsyncContract,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    faults.lost_receipt()
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    value = secrets.token_bytes(32)
    tx = await anchor(
        db_session,
        motion,
        fault_chain,
        value=value,
    )
    assert faults.commits == [value]
    logs = await committed_logs(contract, motion.id, from_block=0)
    assert len(logs) == 1
    p = await proof(db_session, motion.id)
    assert p is not None
    assert p.anchored_tx == logs[0]["transactionHash"].hex()
    assert tx == logs[0]["transactionHash"].hex()


async def test_a_revert(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    faults.reverts()
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(Reverted):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
        )
    p = await proof(db_session, motion.id)
    assert p is None


async def test_an_empty_wallet(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    faults.insufficient_funds()
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(InsufficientFunds) as exc:
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
        )
    assert exc.value.status is MotionStatus.anchoring


async def test_a_wrong_chain(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    faults.wrong_chain()
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(WrongChain):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
        )


async def test_a_wait_that_runs_out(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    faults.not_final()
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(Incomplete):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
        )
    p = await proof(db_session, motion.id)
    assert p is None


async def test_an_unreadable_chain(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
    monkeypatch: pytest.MonkeyPatch,
    dead_url: str,
):
    faults, fault_chain = script
    monkeypatch.setattr(fault_chain.inner.w3.provider, "endpoint_uri", dead_url)
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(ChainUnavailable):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
        )
    assert faults.commits == []


async def test_a_cancel_during_anchoring(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    faults, fault_chain = script

    async def cancel(motion_id: uuid.UUID) -> None:
        async with sessionmaker_factory() as editor:
            _ = await editor.execute(
                update(Motion)
                .where(Motion.id == motion_id)
                .values(motion_status=MotionStatus.cancelled)
            )
            await editor.commit()

    faults.after(cancel)
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    with pytest.raises(CancelledDuringAnchoring):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=secrets.token_bytes(32),
        )
    p = await proof(db_session, motion.id)
    assert p is not None
    motion_status = await db_session.scalar(
        select(Motion.motion_status).where(Motion.id == motion.id)
    )
    assert motion_status == MotionStatus.cancelled


async def test_a_lost_race_same_commitment(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    motion_id = motion.id
    value = secrets.token_bytes(32)
    faults.lost_race(
        lambda tx, v: RosterCommitment(
            motion_id=motion_id,
            merkle_root=v.hex(),
            signature="rival",
            anchored_tx=tx,
            preimage_version=1,
        )
    )
    tx = await anchor(
        db_session,
        motion,
        fault_chain,
        value=value,
    )
    p = await proof(db_session, motion_id)
    assert p is not None and p.signature == "rival"
    assert tx == p.anchored_tx


async def test_a_lost_race_other_commitment(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    motion_id = motion.id
    value = secrets.token_bytes(32)
    faults.lost_race(
        lambda tx, _v: RosterCommitment(
            motion_id=motion_id,
            merkle_root=(b"\x00" * 32).hex(),
            signature="rival",
            anchored_tx=tx,
            preimage_version=1,
        )
    )
    with pytest.raises(ProofRowMismatch):
        _ = await anchor(
            db_session,
            motion,
            fault_chain,
            value=value,
        )


async def test_a_missing_log(
    chain: AsyncWeb3[AsyncHTTPProvider],
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    motion_id = motion.id
    value = secrets.token_bytes(32)
    _ = await fault_chain.inner.commit(motion_id, Kind.ROSTER_ROOT, value)
    head = await chain.eth.block_number
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [1])
    late = FaultChain(
        dataclasses.replace(fault_chain.inner, deploy_block=head + 1), faults
    )
    with pytest.raises(LogMissing):
        _ = await anchor(
            db_session,
            motion,
            late,
            value=value,
        )


async def test_a_held_motion_lock(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    script: tuple[Faults, FaultChain],
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    faults, fault_chain = script
    motion = await make_motion(motion_status=MotionStatus.anchoring)
    value = secrets.token_bytes(32)
    async with sessionmaker_factory() as competitor:
        _ = await competitor.get(Motion, motion.id, with_for_update=True)
        with pytest.raises(LockUnavailable):
            _ = await anchor(db_session, motion, fault_chain, value=value)
    await db_session.rollback()
    await db_session.refresh(motion)
    assert faults.commits == [value]
    assert await proof(db_session, motion.id) is None
    assert motion.motion_status == MotionStatus.anchoring
