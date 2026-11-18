import asyncio
import uuid
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.ballot import (
    MotionNotOpen,
    NotOnRoster,
    Recorded,
    TokenExpired,
    UnitNotHeld,
    record_choice,
)
from app.config import JWT_LEEWAY
from app.fixtures import FIXTURE_ROSTER
from app.merkle import ballot_leaf, commitment
from app.models import BallotEvent, Choice, Motion, MotionStatus
from app.queries import LockUnavailable
from app.schemas import RosterRow
from tests.conftest import MakeMotion, MakeTombstone

EXP = datetime(2026, 1, 1, tzinfo=UTC)
A = FIXTURE_ROSTER[0]


class Clock:
    now: datetime
    reads: int = 0

    def __init__(self, now: datetime) -> None:
        self.now = now

    def __call__(self) -> datetime:
        self.reads += 1
        return self.now


def at(offset: timedelta) -> Clock:
    return Clock(now=EXP + offset)


async def rows(
    session: AsyncSession, motion: Motion, unit: uuid.UUID
) -> Sequence[BallotEvent]:
    return (
        await session.scalars(
            select(BallotEvent)
            .where(BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit)
            .order_by(BallotEvent.seq)
        )
    ).all()


def choices(events: Sequence[BallotEvent]) -> Sequence[Choice]:
    return [e.choice for e in events]


async def record(
    session: AsyncSession,
    motion: Motion,
    *,
    choice: Choice,
    unit: RosterRow = A,
    clock: Callable[[], datetime] | None = None,
) -> Recorded:
    return await record_choice(
        session,
        motion_id=motion.id,
        user_id=unit.user_id,
        unit_id=unit.unit_id,
        choice=choice,
        token_exp=EXP,
        clock=clock if clock is not None else at(timedelta(seconds=0)),
    )


async def test_a_first_cast_records(db_session: AsyncSession, make_motion: MakeMotion):
    motion = await make_motion()
    result = await record(db_session, motion, choice=Choice.yes)
    assert result.created and result.ballot
    events = await rows(db_session, motion, A.unit_id)
    assert len(events) == 1
    assert result.ballot.id == events[0].id
    assert events[0].choice == Choice.yes
    assert (
        events[0].leaf_hash
        == ballot_leaf(
            motion.id,
            commitment(A.unit_id, bytes.fromhex(events[0].salt)),
            Choice.yes,
            A.weight,
        ).hex()
    )


async def test_the_same_choice_again_records_nothing(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    first = await record(db_session, motion, choice=Choice.yes)
    result = await record(db_session, motion, choice=Choice.yes)
    assert first.ballot and result.ballot
    assert result.created is False
    assert result.ballot.id == first.ballot.id
    assert choices(await rows(db_session, motion, A.unit_id)) == [Choice.yes]


async def test_another_choice_records(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    _ = await record(db_session, motion, choice=Choice.yes)
    result = await record(db_session, motion, choice=Choice.no)
    assert result.created is True and result.ballot
    events = await rows(db_session, motion, A.unit_id)
    assert choices(events) == [Choice.yes, Choice.no]
    assert result.ballot.id == events[1].id


async def test_a_withdrawal_without_ballot_records_nothing(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    result = await record(db_session, motion, choice=Choice.withdrawn)
    assert result == Recorded(None, False)
    assert await rows(db_session, motion, A.unit_id) == []


async def test_a_second_withdrawal_records_nothing(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    _ = await record(db_session, motion, choice=Choice.yes)
    first = await record(db_session, motion, choice=Choice.withdrawn)
    result = await record(db_session, motion, choice=Choice.withdrawn)
    assert first.ballot and result.ballot
    assert result.created is False
    assert result.ballot.id == first.ballot.id
    assert choices(await rows(db_session, motion, A.unit_id)) == [
        Choice.yes,
        Choice.withdrawn,
    ]


async def test_a_cast_after_a_withdrawal_records(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    _ = await record(db_session, motion, choice=Choice.yes)
    _ = await record(db_session, motion, choice=Choice.withdrawn)
    result = await record(db_session, motion, choice=Choice.yes)
    assert result.created is True and result.ballot
    events = await rows(db_session, motion, A.unit_id)
    assert choices(events) == [Choice.yes, Choice.withdrawn, Choice.yes]
    assert result.ballot.id == events[2].id


async def test_a_unit_the_caller_does_not_hold_raises(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    other = FIXTURE_ROSTER[1]
    caller = RosterRow(user_id=A.user_id, unit_id=other.unit_id, weight=A.weight)
    with pytest.raises(UnitNotHeld):
        _ = await record(db_session, motion, choice=Choice.yes, unit=caller)
    assert await rows(db_session, motion, other.unit_id) == []


MOTION_STATUS = [
    MotionStatus.anchoring,
    MotionStatus.sealed,
    MotionStatus.sealing,
    MotionStatus.cancelled,
]


@pytest.mark.parametrize("motion_status", MOTION_STATUS)
async def test_a_motion_that_is_not_open_raises(
    db_session: AsyncSession, make_motion: MakeMotion, motion_status: MotionStatus
):
    motion = await make_motion(motion_status=motion_status)
    with pytest.raises(MotionNotOpen):
        _ = await record(db_session, motion, choice=Choice.yes)
    assert await rows(db_session, motion, A.unit_id) == []


@pytest.mark.parametrize(
    ("offset", "expired"),
    [
        (JWT_LEEWAY - timedelta(seconds=0.5), False),
        (JWT_LEEWAY, False),
        (JWT_LEEWAY + timedelta(seconds=0.5), True),
    ],
    ids=["inside", "edge", "past"],
)
async def test_the_expiry_edge(
    db_session: AsyncSession, make_motion: MakeMotion, offset: timedelta, expired: bool
):
    motion = await make_motion()
    clock = at(offset=offset)
    if expired:
        with pytest.raises(TokenExpired):
            _ = await record(db_session, motion, choice=Choice.yes, clock=clock)
        assert await rows(db_session, motion, A.unit_id) == []
    else:
        result = await record(db_session, motion, choice=Choice.yes, clock=clock)
        assert result.created is True
    assert clock.reads == 1


async def test_the_clock_is_read_after_the_lock(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion = await make_motion()
    released = asyncio.Event()

    def clock() -> datetime:
        return EXP + (
            JWT_LEEWAY + timedelta(seconds=1)
            if released.is_set()
            else timedelta(seconds=0)
        )

    async with sessionmaker_factory() as competitor:
        _ = await competitor.get(Motion, motion.id, with_for_update=True)
        task = asyncio.create_task(
            record(db_session, motion, choice=Choice.yes, clock=clock)
        )
        await asyncio.sleep(0.5)
        assert not task.done()
        released.set()
        await competitor.commit()
    with pytest.raises(TokenExpired):
        await task
    assert await rows(db_session, motion, A.unit_id) == []


async def test_a_held_motion_lock_raises(
    db_session: AsyncSession,
    make_motion: MakeMotion,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion = await make_motion()
    async with sessionmaker_factory() as competitor:
        _ = await competitor.get(Motion, motion.id, with_for_update=True)
        with pytest.raises(LockUnavailable):
            _ = await record(db_session, motion, choice=Choice.yes)
    await db_session.rollback()
    await db_session.refresh(motion)
    assert await rows(db_session, motion, A.unit_id) == []


async def test_a_caller_without_a_roster_row_raises(
    db_session: AsyncSession, make_motion: MakeMotion
):
    motion = await make_motion()
    caller = RosterRow(user_id=uuid.uuid4(), unit_id=A.unit_id, weight=A.weight)
    with pytest.raises(NotOnRoster):
        _ = await record(db_session, motion, choice=Choice.yes, unit=caller)
    assert await rows(db_session, motion, A.unit_id) == []


async def test_an_erased_caller_raises(
    db_session: AsyncSession, make_motion: MakeMotion, make_tombstone: MakeTombstone
):
    motion = await make_motion()
    await make_tombstone(event_id=uuid.uuid4(), subject_id=A.user_id)
    with pytest.raises(NotOnRoster):
        _ = await record(db_session, motion, choice=Choice.yes)
    assert await rows(db_session, motion, A.unit_id) == []
