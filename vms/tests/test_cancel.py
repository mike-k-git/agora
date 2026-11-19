import asyncio
import uuid
from decimal import Decimal
from typing import NoReturn, cast

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3

from app.deps import SessionDep, get_contract, get_motion
from app.fixtures import FIXTURE_ROSTER
from app.main import app
from app.models import Motion, MotionStatus, RosterCommitment, RosterEntry
from tests.auth_helpers import bearer, user_token
from tests.conftest import LogRanges, MakeMotion
from tests.driver import COOWNER_A, Driver
from tests.fault_chain import Faults
from tests.payloads import (
    MotionStateResponseBody,
    RosterEntryPayload,
)


async def test_cancel_rejects_a_user_token(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id)

    cancel_res = await client.post(
        f"/motions/{motion_id}/cancel", headers=bearer(user_token(COOWNER_A))
    )
    assert cancel_res.status_code == status.HTTP_401_UNAUTHORIZED
    assert cancel_res.json()["detail"] == "invalid_token"


async def test_cancel_without_a_token_is_401(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id)

    cancel_res = await client.post(
        "/motions/29cc3c3c-940d-4efe-88e3-c5630a1265b1/cancel",
    )
    assert cancel_res.status_code == status.HTTP_401_UNAUTHORIZED
    assert cancel_res.json()["detail"] == "Unauthorized"


@pytest.mark.usefixtures("chain")
async def test_cancel_from_open(api: Driver):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    _ = await api.cancel(motion_id)
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


async def test_cancel_unknown_motion(api: Driver, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id)

    cancel_res = await api.cancel(
        uuid.UUID("27b0e81a-6d4f-486f-ae23-8626703fe40c"),
        expect=status.HTTP_404_NOT_FOUND,
    )
    assert cancel_res.json()["detail"] == "unknown motion"


async def test_cancel_rejected_from_sealing(api: Driver, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.sealing)
    cancel_res = await api.cancel(motion_id, expect=status.HTTP_409_CONFLICT)
    assert cancel_res.json()["detail"] == "motion is sealing or sealed"


async def test_cancel_rejected_from_sealed(api: Driver, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.sealed)
    cancel_res = await api.cancel(motion_id, expect=status.HTTP_409_CONFLICT)
    assert cancel_res.json()["detail"] == "motion is sealing or sealed"


@pytest.mark.usefixtures("chain")
async def test_cancel_is_idempotent(api: Driver):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    _ = await api.cancel(motion_id)
    state_res = await api.state(motion_id)
    data_after_first_cancel = cast(MotionStateResponseBody, state_res.json())
    assert data_after_first_cancel["motion_status"] == MotionStatus.cancelled
    _ = await api.cancel(motion_id)
    state_res = await api.state(motion_id)
    data_after_second_cancel = cast(MotionStateResponseBody, state_res.json())
    assert data_after_second_cancel == data_after_first_cancel


@pytest.mark.usefixtures("chain")
async def test_cancel_from_anchoring(api: Driver, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.anchoring)
    _ = await api.cancel(motion_id)
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


class _SpyContract:
    def __init__(self) -> None:
        self.touched: bool = False

    @property
    def functions(self) -> NoReturn:
        self.touched = True
        raise AssertionError("chain touched on a cancel motion")


async def test_cancel_does_not_read_the_chain(api: Driver, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.open)
    spy = _SpyContract()
    app.dependency_overrides[get_contract] = lambda: spy
    _ = await api.cancel(motion_id)
    assert spy.touched is False


async def test_cast_rejected_on_a_cancelled_motion(
    api: Driver, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    r = await api.cast(
        motion_id,
        user=FIXTURE_ROSTER[0].user_id,
        unit=FIXTURE_ROSTER[0].unit_id,
        choice="yes",
        expect=status.HTTP_409_CONFLICT,
    )
    assert r.json()["detail"] == "motion is not open"


async def test_withdraw_rejected_on_a_cancelled_motion(
    api: Driver, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    r = await api.withdraw(
        motion_id,
        user=FIXTURE_ROSTER[0].user_id,
        unit=FIXTURE_ROSTER[0].unit_id,
        expect=status.HTTP_409_CONFLICT,
    )
    assert r.json()["detail"] == "motion is not open"


@pytest.mark.usefixtures("chain")
async def test_seal_rejected_on_a_cancelled_motion(
    api: Driver, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    r = await api.seal(motion_id, expect=status.HTTP_409_CONFLICT)
    assert r.json()["detail"] == "motion is not open"


async def test_tally_rejected_on_a_cancelled_motion(
    api: Driver, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    r = await api.tally(motion_id, expect=status.HTTP_409_CONFLICT)
    assert r.json()["detail"] == "motion is not sealed"


async def test_receipt_rejected_on_a_cancelled_motion(
    api: Driver, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    r = await api.receipt(
        motion_id, FIXTURE_ROSTER[0].unit_id, expect=status.HTTP_409_CONFLICT
    )
    assert r.json()["detail"] == "motion is not sealed"


@pytest.mark.usefixtures("chain")
async def test_reopen_a_cancelled_motion_is_409(api: Driver):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    _ = await api.cancel(motion_id)
    open2_res = await api.open(motion_id, expect=status.HTTP_409_CONFLICT)
    assert open2_res.json()["detail"] == "motion is cancelled"
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled
    open3_res = await api.open(
        motion_id, threshold=Decimal("0.9000"), expect=status.HTTP_409_CONFLICT
    )
    assert open3_res.json()["detail"] == "motion is cancelled"


@pytest.mark.usefixtures("chain")
async def test_reopen_a_motion_cancelled_before_the_anchor_is_409(
    api: Driver, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    open_res = await api.open(
        motion_id,
        roster=[
            RosterEntryPayload(
                user_id=str(e.user_id), unit_id=str(e.unit_id), weight=str(e.weight)
            )
            for e in FIXTURE_ROSTER
        ],
        expect=status.HTTP_409_CONFLICT,
    )
    assert open_res.json()["detail"] == "motion is cancelled"


@pytest.mark.usefixtures("chain")
async def test_reopen_a_cancelled_motion_without_rows_writes_none(
    api: Driver,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    make_motion: MakeMotion,
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled, roster=[])
    open_res = await api.open(
        motion_id,
        roster=[
            RosterEntryPayload(
                user_id=str(e.user_id), unit_id=str(e.unit_id), weight=str(e.weight)
            )
            for e in FIXTURE_ROSTER
        ],
        expect=status.HTTP_409_CONFLICT,
    )
    assert open_res.json()["detail"] == "motion is cancelled"
    async with sessionmaker_factory() as checker:
        entries = (
            await checker.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        assert entries == []


@pytest.mark.usefixtures("chain")
async def test_roster_served_on_a_cancelled_motion(api: Driver):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    _ = await api.cancel(motion_id)
    _ = await api.roster(motion_id)


@pytest.mark.usefixtures("chain")
async def test_roster_is_409_when_cancelled_before_the_anchor(
    api: Driver,
    make_motion: MakeMotion,
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    roster = await api.roster(motion_id, expect=status.HTTP_409_CONFLICT)
    assert roster.json()["detail"] == "motion was not opened"


@pytest.mark.usefixtures("chain")
async def test_cancel_during_anchoring_survives_the_anchor(
    api: Driver,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    faults: Faults,
):
    motion_id = uuid.uuid4()

    async def cancel(motion_id: uuid.UUID) -> None:
        async with sessionmaker_factory() as editor:
            _ = await editor.execute(
                update(Motion)
                .where(Motion.id == motion_id)
                .values(motion_status=MotionStatus.cancelled)
            )
            await editor.commit()

    faults.after(cancel)
    open_res = await api.open(motion_id, expect=status.HTTP_409_CONFLICT)
    assert open_res.json()["detail"] == "motion was cancelled during anchoring"
    _ = await api.roster(motion_id)
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


@pytest.mark.usefixtures("chain")
async def test_cancel_during_sealing_transition(api: Driver):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    entered, proceed = asyncio.Event(), asyncio.Event()
    calls: list[int] = []

    async def paused_get_motion(motion_id: uuid.UUID, session: SessionDep) -> Motion:
        motion = await get_motion(motion_id, session)
        first = not calls
        calls.append(1)
        if first:
            entered.set()
            _ = await proceed.wait()
        return motion

    app.dependency_overrides[get_motion] = paused_get_motion
    cancel_task = asyncio.create_task(
        api.cancel(motion_id, expect=status.HTTP_409_CONFLICT)
    )
    _ = await asyncio.wait_for(entered.wait(), timeout=1)
    try:
        async with asyncio.timeout(10):
            _ = await api.seal(motion_id)
    finally:
        proceed.set()
    cancel_res = await cancel_task
    assert cancel_res.json()["detail"] == "motion is sealing or sealed"
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.sealed
    _ = await api.tally(motion_id)


@pytest.mark.usefixtures("chain")
async def test_cancelled_retry_adopts_an_on_chain_roster_anchor(
    api: Driver,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    log_ranges: LogRanges,
    faults: Faults,
):
    motion_id = uuid.uuid4()
    open_res = await api.open(motion_id)
    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            delete(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=MotionStatus.anchoring)
        )
        await editor.commit()
    _ = await api.cancel(motion_id)
    sent = len(faults.commits)
    open_res_2 = await api.open(motion_id, expect=status.HTTP_409_CONFLICT)
    assert open_res_2.json()["detail"] == "motion was cancelled during anchoring"
    assert len(log_ranges) != 0
    assert len(faults.commits) == sent
    assert all(f == t for f, t in log_ranges), log_ranges
    async with sessionmaker_factory() as checker:
        rc = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert rc is not None
        assert rc.anchored_tx == open_res.json()["tx_hash"]
    _ = await api.roster(motion_id)
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


@pytest.mark.usefixtures("chain")
async def test_cancelled_retry_with_nothing_on_chain_does_not_broadcast(
    api: Driver,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    faults: Faults,
):
    faults.broadcast_fails()
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    state_res = await api.state(motion_id)
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.anchoring
    _ = await api.cancel(motion_id)
    sent = len(faults.commits)
    open_res = await api.open(motion_id, expect=status.HTTP_409_CONFLICT)
    assert open_res.json()["detail"] == "motion is cancelled"
    assert len(faults.commits) == sent
    async with sessionmaker_factory() as checker:
        rc = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert rc is None
    roster_res = await api.roster(motion_id, expect=status.HTTP_409_CONFLICT)
    assert roster_res.json()["detail"] == "motion was not opened"


async def test_open_on_a_cancelled_motion_the_read_fails(
    api: Driver,
    make_motion: MakeMotion,
    chain: AsyncWeb3[AsyncHTTPProvider],
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)
    monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)
    r = await api.open(motion_id, expect=status.HTTP_503_SERVICE_UNAVAILABLE)
    assert r.json()["detail"] == "chain_unavailable"
