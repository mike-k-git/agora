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
async def test_tally_answers_409_if_motion_is_not_sealed(
    api: Driver,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    motion_status: MotionStatus,
):
    motion_id, unit_id = uuid.uuid4(), uuid.uuid4()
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
    receipt = await api.tally(motion_id, expect=status.HTTP_409_CONFLICT)
    assert receipt.json()["detail"] == "motion is not sealed"


@pytest.mark.usefixtures("chain")
async def test_tally_leaf_count_skips_a_withdrawn_unit(api: Driver):
    motion_id = uuid.uuid4()
    user_a, user_b, unit_a, unit_b = (
        uuid.uuid4(),
        uuid.uuid4(),
        uuid.uuid4(),
        uuid.uuid4(),
    )
    _ = await api.open(
        motion_id, roster=pair_roster(users=(user_a, user_b), units=(unit_a, unit_b))
    )
    _ = await api.cast(motion_id, user=user_a, unit=unit_a, choice="yes")
    _ = await api.cast(motion_id, user=user_b, unit=unit_b, choice="no")
    _ = await api.withdraw(motion_id, user=user_b, unit=unit_b)
    _ = await api.seal(motion_id)
    r = await api.tally(motion_id)
    assert r.json()["leaf_count"] == 1
