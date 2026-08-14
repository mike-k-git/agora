from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select

from app.deps import ErasureCallerDep, SessionDep
from app.models import ErasedSubject
from app.schemas import AccountErased, LowercaseUUID

router = APIRouter(prefix="/internal/v1/account-erasures", tags=["internal"])


@router.put("/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def record_erasure(
    event_id: LowercaseUUID,
    body: AccountErased,
    caller: ErasureCallerDep,
    session: SessionDep,
):
    row = await session.scalar(
        select(ErasedSubject).where(ErasedSubject.event_id == event_id)
    )

    if row:
        stored = (row.type, row.schema_version, row.subject_id, row.erased_at)
        sent = (body.type, body.schema_version, body.subject_id, body.erased_at)

        if stored == sent:
            return

        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="event_id_conflict"
        )

    subject = await session.scalar(
        select(ErasedSubject).where(ErasedSubject.subject_id == body.subject_id)
    )

    if subject:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="subject_already_erased"
        )

    # insert, clear roster links
    return
