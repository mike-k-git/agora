import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from fastapi import status
from httpx import AsyncClient, Response

from app.models import QuorumBasis
from tests.auth_helpers import bearer, service_token, user_token
from tests.payloads import (
    DEFAULT_QUORUM_THRESHOLD,
    DEFAULT_THRESHOLD,
    MotionPayload,
    RosterEntryPayload,
)

SHARED_UNIT = uuid.UUID("d189490f-4895-4926-8422-16e958ef681c")
COOWNER_A = uuid.UUID("8aa0c58e-3f4d-4488-a178-68a855dd17fc")
COOWNER_B = uuid.UUID("4c97a9dc-6b29-4e79-9a6e-b4c03adb1045")
SINGLE_UNIT_C = uuid.UUID("1136c45e-d1d8-4ab5-8c67-70b51639e48b")
USER_C = uuid.UUID("fafea134-f720-4834-9855-35a9c2b8cc75")
SINGLE_UNIT_D = uuid.UUID("b0bc05df-fa78-41b1-a923-0cc13bf1d0f7")
USER_D = uuid.UUID("57496bfd-e18a-44b5-b6a8-b42c7dbe0b0a")
SILENT_UNIT = uuid.UUID("79dfa874-b2ef-4bfa-aa96-ee2504d5023d")
SILENT_USER = uuid.UUID("5642877f-1a37-4a2c-a9ba-5c3c6502eefa")

ROSTER: list[RosterEntryPayload] = [
    {
        "user_id": str(COOWNER_A),
        "unit_id": str(SHARED_UNIT),
        "weight": "2.5",
    },
    {
        "user_id": str(COOWNER_B),
        "unit_id": str(SHARED_UNIT),
        "weight": "2.5",
    },
    {
        "user_id": str(USER_C),
        "unit_id": str(SINGLE_UNIT_C),
        "weight": "1.0",
    },
    {
        "user_id": str(USER_D),
        "unit_id": str(SINGLE_UNIT_D),
        "weight": "1.0",
    },
    {
        "user_id": str(SILENT_USER),
        "unit_id": str(SILENT_UNIT),
        "weight": "1.0",
    },
]


def pair_roster(
    *, users: tuple[uuid.UUID, uuid.UUID], units: tuple[uuid.UUID, uuid.UUID]
) -> list[RosterEntryPayload]:
    return [
        {"user_id": str(users[0]), "unit_id": str(units[0]), "weight": "2.5"},
        {"user_id": str(users[1]), "unit_id": str(units[1]), "weight": "1.0000"},
    ]


def _checked(response: Response, expect: int) -> Response:
    assert response.status_code == expect, (
        f"{response.status_code} != {expect}: {response.text}"
    )
    return response


@dataclass(frozen=True)
class Driver:
    client: AsyncClient

    async def open(
        self,
        motion_id: uuid.UUID,
        *,
        roster: list[RosterEntryPayload] = ROSTER,
        quorum_basis: QuorumBasis = QuorumBasis.headcount,
        quorum_threshold: Decimal | str = DEFAULT_QUORUM_THRESHOLD,
        threshold: Decimal | str = DEFAULT_THRESHOLD,
        expect: int = status.HTTP_200_OK,
    ) -> Response:
        payload: MotionPayload = {
            "id": str(motion_id),
            "quorum_basis": quorum_basis,
            "quorum_threshold": str(quorum_threshold),
            "threshold": str(threshold),
            "roster": roster,
        }
        response = await self.client.post(
            "/motions/open", json=payload, headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def cancel(
        self, motion_id: uuid.UUID, *, expect: int = status.HTTP_204_NO_CONTENT
    ) -> Response:
        response = await self.client.post(
            f"/motions/{motion_id}/cancel", headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def state(
        self, motion_id: uuid.UUID, *, expect: int = status.HTTP_200_OK
    ) -> Response:
        response = await self.client.get(
            f"/motions/{motion_id}", headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def seal(
        self, motion_id: uuid.UUID, *, expect: int = status.HTTP_200_OK
    ) -> Response:
        response = await self.client.post(
            f"/motions/{motion_id}/seal", headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def tally(
        self, motion_id: uuid.UUID, *, expect: int = status.HTTP_200_OK
    ) -> Response:
        response = await self.client.get(
            f"/motions/{motion_id}/tally", headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def roster(
        self, motion_id: uuid.UUID, *, expect: int = status.HTTP_200_OK
    ) -> Response:
        response = await self.client.get(
            f"/motions/{motion_id}/roster", headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def receipt(
        self, motion_id: uuid.UUID, unit: uuid.UUID, *, expect: int = status.HTTP_200_OK
    ) -> Response:
        response = await self.client.get(
            f"/motions/{motion_id}/receipt/{unit}", headers=bearer(service_token())
        )
        return _checked(response, expect)

    async def cast(
        self,
        motion_id: uuid.UUID,
        *,
        user: uuid.UUID,
        unit: uuid.UUID,
        choice: Literal["yes", "no"],
        expect: int = status.HTTP_201_CREATED,
    ) -> Response:
        response = await self.client.post(
            f"/motions/{motion_id}/ballots",
            json={"choice": choice, "unit_id": str(unit)},
            headers=bearer(user_token(user)),
        )
        return _checked(response, expect)

    async def withdraw(
        self,
        motion_id: uuid.UUID,
        *,
        user: uuid.UUID,
        unit: uuid.UUID,
        expect: int = status.HTTP_204_NO_CONTENT,
    ) -> Response:
        response = await self.client.delete(
            f"/motions/{motion_id}/ballots/{unit}", headers=bearer(user_token(user))
        )
        return _checked(response, expect)

    async def subject_ballots(
        self, subject: uuid.UUID, *, expect: int = status.HTTP_200_OK
    ) -> Response:
        response = await self.client.get(
            f"/internal/v1/subjects/{subject}/ballots", headers=bearer(service_token())
        )
        return _checked(response, expect)
