from fastapi import APIRouter, Depends

from app.deps import SessionDep, current_service
from app.queries import subject_ballots
from app.schemas import LowercaseUUID, SubjectBallots, UnitBallot

router: APIRouter = APIRouter(prefix="/internal/v1/subjects", tags=["internal"])


@router.get(
    "/{subject_id}/ballots",
    response_model=SubjectBallots,
    dependencies=[Depends(current_service)],
)
async def ballots(subject_id: LowercaseUUID, session: SessionDep):
    rows = await subject_ballots(subject_id, session)
    return SubjectBallots(
        unit_ballots=[
            UnitBallot(
                motion_id=e.motion_id,
                unit_id=e.unit_id,
                weight=e.weight,
                choice=b.choice if b else None,
                cast_at=b.cast_at if b else None,
            )
            for e, b in rows
        ]
    )
