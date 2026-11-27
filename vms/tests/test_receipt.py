import uuid

import pytest
from fastapi import status
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import Motion, MotionStatus
from tests.driver import Driver, pair_roster


@pytest.mark.parametrize(
    "motion_status",
    [s for s in MotionStatus if s is not MotionStatus.sealed],
)
@pytest.mark.usefixtures("chain")
async def test_receipt_answers_409_if_motion_is_not_sealed(
    api: Driver,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    motion_status: MotionStatus,
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    _ = await api.open(
        motion_id,
        roster=pair_roster(
            users=(uuid.uuid4(), uuid.uuid4()), units=(unit_id, uuid.uuid4())
        ),
    )
    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=motion_status)
        )
        await editor.commit()
    receipt = await api.receipt(motion_id, unit_id, expect=status.HTTP_409_CONFLICT)
    assert receipt.json()["detail"] == "motion is not sealed"
