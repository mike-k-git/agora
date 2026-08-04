import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.merkle import ballot_leaf, commitment
from app.models import BallotEvent, Choice, Motion, RosterEntry

LATEST_FIRST = (BallotEvent.seq.desc(),)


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
    entry = await session.scalar(
        select(RosterEntry).where(
            RosterEntry.motion_id == motion_id, RosterEntry.user_id == user_id
        )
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
    motion = await session.get(
        Motion, motion_id, with_for_update=True, populate_existing=True
    )
    if motion is None:
        raise RuntimeError("MotionDep resolved this row in the same transaction")
    return motion
