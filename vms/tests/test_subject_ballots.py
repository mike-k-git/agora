import logging
import uuid
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import cast

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import CHALLENGE_INVALID_TOKEN
from app.main import app
from app.models import Motion, MotionStatus
from app.schemas import CastChoice, RosterRow
from tests.auth_helpers import bearer, erasure_token, service_token, user_token
from tests.conftest import MakeMotion
from tests.contract.loader import erasure_body
from tests.payloads import (
    OpenAPISchema,
    SubjectBallotsResponseBody,
    UnitBallotResponseBody,
)

SUBJECT, OTHER, UNIT_A, UNIT_B = (
    uuid.UUID("238122a2-efce-4593-9905-3067293e3c29"),
    uuid.UUID("b2cc74a5-2c94-42df-918b-d1c7537adf08"),
    uuid.UUID("1eb184aa-45f4-4757-af56-57724ababbfe"),
    uuid.UUID("29884348-7ece-4bd0-b2ee-21b45ec69d0e"),
)


async def get_ballots(
    client: AsyncClient, subject_id: uuid.UUID
) -> list[UnitBallotResponseBody]:
    r = await client.get(
        f"/internal/v1/subjects/{subject_id}/ballots", headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK
    return cast(SubjectBallotsResponseBody, r.json())["unit_ballots"]


async def cast_ballot(
    client: AsyncClient,
    motion: Motion,
    user: uuid.UUID,
    unit: uuid.UUID,
    choice: CastChoice,
) -> None:
    r = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": choice.value, "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )
    assert r.status_code == status.HTTP_201_CREATED


async def test_a_unit_without_a_ballot_has_no_choice(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion(
        roster=[RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000"))]
    )
    ballots = await get_ballots(client, SUBJECT)
    assert ballots == [
        {
            "motion_id": str(motion.id),
            "unit_id": str(UNIT_A),
            "weight": "1.0000",
            "choice": None,
            "cast_at": None,
        }
    ]


async def test_the_row_holds_the_latest_ballot(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion(
        roster=[RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000"))]
    )
    await cast_ballot(client, motion, SUBJECT, UNIT_A, CastChoice.yes)
    await cast_ballot(client, motion, SUBJECT, UNIT_A, CastChoice.no)
    ballots = await get_ballots(client, SUBJECT)
    assert len(ballots) == 1
    assert ballots[0]["choice"] == "no"


async def test_a_withdrawn_ballot_stays_visible(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion(
        roster=[RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000"))]
    )
    await cast_ballot(client, motion, SUBJECT, UNIT_A, CastChoice.yes)
    r = await client.delete(
        f"/motions/{motion.id}/ballots/{UNIT_A}", headers=bearer(user_token(SUBJECT))
    )
    assert r.status_code == status.HTTP_204_NO_CONTENT
    ballots = await get_ballots(client, SUBJECT)
    assert ballots[0]["choice"] == "withdrawn"
    assert ballots[0]["cast_at"] is not None


async def test_a_co_owner_ballot_is_the_unit_ballot(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion(
        roster=[
            RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000")),
            RosterRow(user_id=OTHER, unit_id=UNIT_A, weight=Decimal("1.0000")),
        ]
    )
    await cast_ballot(client, motion, OTHER, UNIT_A, CastChoice.yes)
    ballots = await get_ballots(client, SUBJECT)
    assert len(ballots) == 1
    assert ballots[0]["unit_id"] == str(UNIT_A)
    assert ballots[0]["choice"] == "yes"


async def test_a_ballot_of_another_unit_stays_out(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion(
        roster=[
            RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000")),
            RosterRow(user_id=OTHER, unit_id=UNIT_B, weight=Decimal("1.0000")),
        ]
    )
    await cast_ballot(client, motion, OTHER, UNIT_B, CastChoice.yes)
    ballots = await get_ballots(client, SUBJECT)
    assert len(ballots) == 1
    assert ballots[0]["unit_id"] == str(UNIT_A)
    assert ballots[0]["choice"] is None


async def test_rows_follow_motion_then_unit(
    client: AsyncClient, make_motion: MakeMotion
):
    M1 = uuid.UUID("1cbc57df-86d5-4238-a1aa-39331df15d25")
    M2 = uuid.UUID("9db1db87-9de9-4510-a999-b204aff4d92c")
    _ = await make_motion(
        id=M2,
        roster=[
            RosterRow(user_id=SUBJECT, unit_id=UNIT_B, weight=Decimal("1.0000")),
            RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000")),
        ],
    )
    _ = await make_motion(
        id=M1,
        roster=[
            RosterRow(user_id=SUBJECT, unit_id=UNIT_B, weight=Decimal("1.0000")),
            RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000")),
        ],
    )
    ballots = await get_ballots(client, SUBJECT)
    assert [(b["motion_id"], b["unit_id"]) for b in ballots] == [
        (str(M1), str(UNIT_A)),
        (str(M1), str(UNIT_B)),
        (str(M2), str(UNIT_A)),
        (str(M2), str(UNIT_B)),
    ]


async def test_a_motion_in_anchoring_has_rows(
    client: AsyncClient, make_motion: MakeMotion
):
    _ = await make_motion(
        motion_status=MotionStatus.anchoring,
        roster=[RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000"))],
    )
    ballots = await get_ballots(client, SUBJECT)
    assert len(ballots) == 1


async def test_an_erased_subject_has_no_rows(
    client: AsyncClient, make_motion: MakeMotion
):
    _ = await make_motion(
        roster=[RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000"))],
    )
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json={
            "type": "core.account-erased.v1",
            "schemaVersion": 1,
            "subjectId": str(SUBJECT),
            "erasedAt": "2026-08-11T10:00:00.000Z",
        },
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_204_NO_CONTENT
    ballots = await get_ballots(client, SUBJECT)
    assert ballots == []


async def test_an_unknown_subject_has_no_rows(
    client: AsyncClient,
    make_motion: MakeMotion,
):
    _ = await make_motion(
        roster=[RosterRow(user_id=OTHER, unit_id=UNIT_A, weight=Decimal("1.0000"))],
    )
    ballots = await get_ballots(client, SUBJECT)
    assert ballots == []


async def test_a_row_holds_only_five_keys(
    client: AsyncClient,
    make_motion: MakeMotion,
):
    motion = await make_motion(
        roster=[RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000"))],
    )
    await cast_ballot(client, motion, SUBJECT, UNIT_A, CastChoice.yes)
    ballots = await get_ballots(client, SUBJECT)
    assert len(ballots) == 1
    assert set(ballots[0]) == {"motion_id", "unit_id", "weight", "choice", "cast_at"}


async def test_an_erasure_token_is_rejected(client: AsyncClient):
    r = await client.get(
        f"/internal/v1/subjects/{SUBJECT}/ballots", headers=bearer(erasure_token())
    )
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == CHALLENGE_INVALID_TOKEN


async def test_a_user_token_is_rejected(client: AsyncClient):
    r = await client.get(
        f"/internal/v1/subjects/{SUBJECT}/ballots", headers=bearer(user_token(SUBJECT))
    )
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == CHALLENGE_INVALID_TOKEN


async def test_openapi_names_the_service_token():
    schema = cast(OpenAPISchema, cast(object, app.openapi()))
    assert (
        schema["paths"]["/internal/v1/subjects/{subject_id}/ballots"]["get"][
            "security"
        ][0]["ServiceToken"]
        == []
    )


def after_first_call[**P, R](
    fn: Callable[P, Awaitable[R]], hook: Callable[[], Awaitable[None]]
) -> Callable[P, Awaitable[R]]:
    armed = [True]

    async def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        result = await fn(*args, **kwargs)
        if armed[0]:
            armed[0] = False
            await hook()
        return result

    return wrapper


async def test_an_erasure_between_the_reads_does_not_show(
    client: AsyncClient,
    make_motion: MakeMotion,
    monkeypatch: pytest.MonkeyPatch,
):
    motion = await make_motion(
        roster=[
            RosterRow(user_id=SUBJECT, unit_id=UNIT_A, weight=Decimal("1.0000")),
            RosterRow(user_id=OTHER, unit_id=UNIT_A, weight=Decimal("1.0000")),
        ],
    )

    async def erase_then_cast() -> None:
        r = await client.put(
            f"/internal/v1/account-erasures/{uuid.uuid4()}",
            json=erasure_body(SUBJECT),
            headers=bearer(erasure_token()),
        )
        assert r.status_code == status.HTTP_204_NO_CONTENT
        await cast_ballot(client, motion, OTHER, UNIT_A, CastChoice.yes)

    monkeypatch.setattr(
        AsyncSession, "execute", after_first_call(AsyncSession.execute, erase_then_cast)
    )
    ballots = await get_ballots(client, SUBJECT)

    assert len(ballots) == 1
    assert ballots[0]["choice"] is None


@pytest.mark.parametrize(
    "path",
    [
        f"/api/vms/internal/v1/subjects/{SUBJECT}/ballots",
        f"/internal/v1/subjects/{SUBJECT}/ballots",
    ],
    ids=["dev", "prod"],
)
async def test_the_access_log_redacts_the_subject(path: str):
    record = logging.LogRecord(
        name="uvicorn.access",
        level=logging.INFO,
        pathname="/",
        lineno=1,
        msg='%s - "%s %s HTTP/%s" %d',
        args=(
            "127.0.0.1:5000",
            "GET",
            path,
            "1.1",
            200,
        ),
        exc_info=None,
    )
    _ = logging.getLogger("uvicorn.access").filter(record)
    assert "<redacted>" in record.getMessage()
    assert str(SUBJECT) not in record.getMessage()
