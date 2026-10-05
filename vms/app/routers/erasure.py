import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import SessionDep, current_erasure_caller
from app.models import ErasedSubject, RosterEntry
from app.queries import lock_tombstones, translate_lock_timeout
from app.schemas import AccountErased, LowercaseUUID

router = APIRouter(prefix="/internal/v1/account-erasures", tags=["internal"])

logger = logging.getLogger(__name__)


async def _already_recorded(
    event_id: uuid.UUID, body: AccountErased, session: AsyncSession
) -> bool:
    row = await session.scalar(
        select(ErasedSubject).where(ErasedSubject.event_id == event_id)
    )

    if row is None:
        subject = await session.scalar(
            select(ErasedSubject).where(ErasedSubject.subject_id == body.subject_id)
        )

        if subject:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail="subject_already_erased"
            )

        return False

    stored = (row.type, row.schema_version, row.subject_id, row.erased_at)
    sent = (body.type, body.schema_version, body.subject_id, body.erased_at)

    if stored != sent:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="event_id_conflict"
        )

    return True


async def _clear_roster_identity(subject_id: uuid.UUID, session: AsyncSession) -> None:
    # Lock the rows in the order of the cast, so the update cannot deadlock with it.
    _ = await session.execute(
        select(RosterEntry.id)
        .where(RosterEntry.user_id == subject_id)
        .order_by(RosterEntry.motion_id, RosterEntry.unit_id)
        .with_for_update(key_share=True)
    )
    _ = await session.execute(
        update(RosterEntry)
        .where(RosterEntry.user_id == subject_id)
        .values(user_id=None)
    )


@router.put(
    "/{event_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(current_erasure_caller)],
)
async def record_erasure(
    event_id: LowercaseUUID,
    body: AccountErased,
    session: SessionDep,
):
    await lock_tombstones(session, exclusive=True)

    if await _already_recorded(event_id, body, session):
        with translate_lock_timeout():
            await _clear_roster_identity(body.subject_id, session)
            await session.commit()
        return

    erasure = ErasedSubject(
        subject_id=body.subject_id,
        erased_at=body.erased_at,
        event_id=event_id,
        type=body.type,
        schema_version=body.schema_version,
    )

    with translate_lock_timeout():
        try:
            session.add(erasure)
            await _clear_roster_identity(body.subject_id, session)
            await session.commit()
        except IntegrityError:
            logger.warning("concurrent erasure insert for event %s, retrying", event_id)
            await session.rollback()

            if await _already_recorded(event_id, body, session):
                return
            raise
