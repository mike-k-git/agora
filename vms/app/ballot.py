import secrets
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import NamedTuple

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import JWT_LEEWAY
from app.merkle import ballot_leaf, commitment
from app.models import BallotEvent, Choice, MotionStatus
from app.queries import get_voter_entries, latest_ballot, lock_motion


class BallotError(Exception): ...


class UnitNotHeld(BallotError): ...


class TokenExpired(BallotError): ...


class MotionNotOpen(BallotError): ...


class NotOnRoster(BallotError): ...


class Recorded(NamedTuple):
    ballot: BallotEvent | None
    created: bool


def utc_now() -> datetime:
    return datetime.now(tz=UTC)


async def record_choice(
    session: AsyncSession,
    *,
    motion_id: uuid.UUID,
    user_id: uuid.UUID,
    unit_id: uuid.UUID,
    choice: Choice,
    token_exp: datetime,
    clock: Callable[[], datetime] = utc_now,
) -> Recorded:
    entries = await get_voter_entries(motion_id, user_id, session)
    if not entries:
        raise NotOnRoster
    entry = entries.get(unit_id)
    if entry is None:
        raise UnitNotHeld
    motion = await lock_motion(motion_id, session)
    if token_exp + JWT_LEEWAY < clock():
        raise TokenExpired
    if motion.motion_status is not MotionStatus.open:
        raise MotionNotOpen
    latest = await latest_ballot(motion_id, entry.unit_id, session)
    current = latest.choice if latest else Choice.withdrawn
    if current == choice:
        return Recorded(latest, created=False)
    salt = secrets.token_bytes(32)
    leaf = ballot_leaf(motion_id, commitment(entry.unit_id, salt), choice, entry.weight)
    event = BallotEvent(
        motion_id=motion_id,
        unit_id=entry.unit_id,
        choice=choice,
        weight=entry.weight,
        salt=salt.hex(),
        leaf_hash=leaf.hex(),
    )
    session.add(event)
    await session.commit()
    return Recorded(event, created=True)
