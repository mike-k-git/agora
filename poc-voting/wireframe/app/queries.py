import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.merkle import ballot_leaf, commitment
from app.models import BallotEvent, Choice, RosterEntry


async def get_roster_entry(
    motion_id: uuid.UUID, unit_id: uuid.UUID, session: AsyncSession
) -> RosterEntry:
    entry = await session.scalar(
        select(RosterEntry).where(
            RosterEntry.motion_id == motion_id, RosterEntry.unit_id == unit_id
        )
    )

    if entry is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="unknown roster entry")

    if entry.eligible is False:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="unit is not eligible")

    return entry


async def get_live_ballots(
    motion_id: uuid.UUID, session: AsyncSession
) -> list[BallotEvent]:
    live = await session.scalars(
        select(BallotEvent)
        .where(BallotEvent.motion_id == motion_id)
        .distinct(BallotEvent.unit_id)
        .order_by(BallotEvent.unit_id, BallotEvent.cast_at.desc())
    )

    return [ballot for ballot in live if ballot.choice != Choice.withdrawn]


def leaf_of(ballot: BallotEvent) -> bytes:
    return ballot_leaf(
        ballot.motion_id,
        commitment(ballot.unit_id, bytes.fromhex(ballot.salt)),
        ballot.choice,
        ballot.weight,
    )
