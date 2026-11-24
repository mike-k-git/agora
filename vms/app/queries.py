import uuid
from collections.abc import Sequence
from contextlib import contextmanager

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.merkle import ballot_leaf, commitment
from app.models import (
    BallotEvent,
    Choice,
    ErasedSubject,
    Motion,
    RosterCommitment,
    RosterEntry,
)

LATEST_FIRST = (BallotEvent.seq.desc(),)

LOCK_NOT_AVAILABLE = "55P03"

# One key covers all subjects, so an erasure waits for every open in progress.
# The upgrade is one key per subject, which is limited by shared memory.
# On Postgres 18, 12,000 keys worked and 20,000 failed (04-10-2026).
TOMBSTONE_LOCK = 5990916393468212997


class LockUnavailable(Exception): ...


@contextmanager
def translate_lock_timeout():
    try:
        yield
    except DBAPIError as e:
        if getattr(e.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
            raise
        raise LockUnavailable from e


async def latest_ballot(
    motion_id: uuid.UUID, unit_id: uuid.UUID, session: AsyncSession
) -> BallotEvent | None:
    return await session.scalar(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id, BallotEvent.unit_id == unit_id)
        .order_by(*LATEST_FIRST)
        .limit(1)
    )


async def get_voter_entries(
    motion_id: uuid.UUID, user_id: uuid.UUID, session: AsyncSession
) -> dict[uuid.UUID, RosterEntry]:
    with translate_lock_timeout():
        entries_result = (
            await session.scalars(
                select(RosterEntry)
                .where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.user_id == user_id,
                    ~select(ErasedSubject.subject_id)
                    .where(ErasedSubject.subject_id == user_id)
                    .exists(),
                )
                .order_by(RosterEntry.unit_id)
                .with_for_update(read=True)
            )
        ).all()

    return {e.unit_id: e for e in entries_result}


async def get_live_ballots(
    motion_id: uuid.UUID, session: AsyncSession
) -> list[BallotEvent]:
    live = await session.scalars(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id)
        .ext(distinct_on(BallotEvent.unit_id))
        .order_by(BallotEvent.unit_id, *LATEST_FIRST)
    )

    return [ballot for ballot in live if ballot.choice != Choice.withdrawn]


async def subject_ballots(
    subject_id: uuid.UUID, session: AsyncSession
) -> list[tuple[RosterEntry, BallotEvent | None]]:
    motions = select(RosterEntry.motion_id).where(RosterEntry.user_id == subject_id)
    latest = (
        select(BallotEvent)
        .where(BallotEvent.motion_id.in_(motions))
        .ext(distinct_on(BallotEvent.motion_id, BallotEvent.unit_id))
        .order_by(BallotEvent.motion_id, BallotEvent.unit_id, *LATEST_FIRST)
        .subquery()
    )
    ballot = aliased(BallotEvent, latest)
    rows = await session.execute(
        select(RosterEntry, ballot)
        .outerjoin(
            ballot,
            (ballot.motion_id == RosterEntry.motion_id)
            & (ballot.unit_id == RosterEntry.unit_id),
        )
        .where(RosterEntry.user_id == subject_id)
        .order_by(RosterEntry.motion_id, RosterEntry.unit_id)
    )
    return [(e, b) for e, b in rows]


def leaf_of(ballot: BallotEvent) -> bytes:
    return ballot_leaf(
        ballot.motion_id,
        commitment(ballot.unit_id, bytes.fromhex(ballot.salt)),
        ballot.choice,
        ballot.weight,
    )


async def lock_motion(motion_id: uuid.UUID, session: AsyncSession) -> Motion:
    with translate_lock_timeout():
        motion = await session.get(
            Motion, motion_id, with_for_update=True, populate_existing=True
        )
    if motion is None:
        raise RuntimeError("MotionDep resolved this row in the same transaction")
    return motion


async def tombstoned_subjects(
    user_ids: list[uuid.UUID], session: AsyncSession
) -> set[uuid.UUID]:
    return set(
        (
            await session.scalars(
                select(ErasedSubject.subject_id).where(
                    ErasedSubject.subject_id.in_(user_ids)
                )
            )
        ).all()
    )


async def lock_tombstones(session: AsyncSession, *, exclusive: bool) -> None:
    lock = (
        func.pg_advisory_xact_lock if exclusive else func.pg_advisory_xact_lock_shared
    )
    with translate_lock_timeout():
        _ = await session.execute(select(lock(TOMBSTONE_LOCK)))


async def get_roster_commitment(
    motion_id: uuid.UUID, session: AsyncSession
) -> RosterCommitment | None:
    return await session.scalar(
        select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
    )


async def get_roster_entries(
    motion_id: uuid.UUID, session: AsyncSession
) -> Sequence[RosterEntry]:
    return (
        await session.scalars(
            select(RosterEntry).where(RosterEntry.motion_id == motion_id)
        )
    ).all()
