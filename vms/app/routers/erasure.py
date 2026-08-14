import uuid

from fastapi import APIRouter, status

from app.deps import ErasureCallerDep, SessionDep
from app.schemas import AccountErased

router = APIRouter(prefix="/internal/v1/account-erasures", tags=["internal"])


@router.put("/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def record_erasure(
    event_id: uuid.UUID,
    body: AccountErased,
    caller: ErasureCallerDep,
    session: SessionDep,
):
    return
