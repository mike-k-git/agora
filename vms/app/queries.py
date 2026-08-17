import uuid
from contextlib import contextmanager

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.merkle import ballot_leaf, commitment
from app.models import BallotEvent, Choice, ErasedSubject, Motion, RosterEntry

LATEST_FIRST = (BallotEvent.seq.desc(),)

LOCK_NOT_AVAILABLE = "55P03"


@contextmanager
def _translate_lock_timeout():
    try:
        yield
    except DBAPIError as e:
        if getattr(e.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
            raise
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="lock is not available"
        ) from e


async def latest_ballot(
    motion_id: uuid.UUID, unit_id: uuid.UUID, session: AsyncSession
) -> BallotEvent | None:
    return await session.scalar(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id, BallotEvent.unit_id == unit_id)
        .order_by(*LATEST_FIRST)
        .limit(1)
    )


async def get_voter_entry(
    motion_id: uuid.UUID, user_id: uuid.UUID, session: AsyncSession
) -> RosterEntry:
    with _translate_lock_timeout():
        entry = await session.scalar(
            select(RosterEntry)
            .where(
                RosterEntry.motion_id == motion_id,
                RosterEntry.user_id == user_id,
                ~select(ErasedSubject.subject_id)
                .where(ErasedSubject.subject_id == user_id)
                .exists(),
            )
            .with_for_update(read=True)
        )

    if entry is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="voter is not authorized")

    return entry


async def get_live_ballots(
    motion_id: uuid.UUID, session: AsyncSession
) -> list[BallotEvent]:
    live = await session.scalars(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id)
        .distinct(BallotEvent.unit_id)
        .order_by(BallotEvent.unit_id, *LATEST_FIRST)
    )

    return [ballot for ballot in live if ballot.choice != Choice.withdrawn]


def leaf_of(ballot: BallotEvent) -> bytes:
    return ballot_leaf(
        ballot.motion_id,
        commitment(ballot.unit_id, bytes.fromhex(ballot.salt)),
        ballot.choice,
        ballot.weight,
    )


async def lock_motion(motion_id: uuid.UUID, session: AsyncSession) -> Motion:
    with _translate_lock_timeout():
        motion = await session.get(
            Motion, motion_id, with_for_update=True, populate_existing=True
        )
    if motion is None:
        raise RuntimeError("MotionDep resolved this row in the same transaction")
    return motion
