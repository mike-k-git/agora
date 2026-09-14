import uuid

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import Motion, MotionStatus
from tests.auth_helpers import bearer, service_token
from tests.payloads import open_motion_payload


@pytest.mark.parametrize(
    "motion_status",
    [s for s in MotionStatus if s is not MotionStatus.sealed],
)
@pytest.mark.usefixtures("chain")
async def test_receipt_answers_409_if_motion_is_not_sealed(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    motion_status: MotionStatus,
):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(unit_id, uuid.uuid4()),
    )

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == motion_id)
            .values(motion_status=motion_status)
        )
        await editor.commit()

    receipt = await client.get(
        f"/motions/{motion_id}/receipt/{unit_id}", headers=bearer(service_token())
    )
    assert receipt.status_code == status.HTTP_409_CONFLICT
    assert receipt.json()["detail"] == "motion is not sealed"
