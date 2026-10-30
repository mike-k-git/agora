import uuid
from decimal import Decimal
from typing import cast

import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Decision, Outcome, QuorumBasis
from tests.auth_helpers import bearer, service_token, user_token
from tests.merkle_helpers import fold_path, rebuild_leaf
from tests.payloads import (
    MotionPayload,
    ReceiptResponseBody,
    RosterResponseBody,
    TallyResponseBody,
)


@pytest.mark.usefixtures("chain")
async def test_lifecycle(client: AsyncClient, db_session: AsyncSession):
    shared_unit = uuid.UUID("d189490f-4895-4926-8422-16e958ef681c")
    coowner_a = uuid.UUID("8aa0c58e-3f4d-4488-a178-68a855dd17fc")
    coowner_b = uuid.UUID("4c97a9dc-6b29-4e79-9a6e-b4c03adb1045")

    single_unit_c = uuid.UUID("1136c45e-d1d8-4ab5-8c67-70b51639e48b")
    user_c = uuid.UUID("fafea134-f720-4834-9855-35a9c2b8cc75")

    single_unit_d = uuid.UUID("b0bc05df-fa78-41b1-a923-0cc13bf1d0f7")
    user_d = uuid.UUID("57496bfd-e18a-44b5-b6a8-b42c7dbe0b0a")

    silent_unit = uuid.UUID("79dfa874-b2ef-4bfa-aa96-ee2504d5023d")
    silent_user = uuid.UUID("5642877f-1a37-4a2c-a9ba-5c3c6502eefa")

    motion_id = uuid.uuid4()

    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.45",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{coowner_a}",
                "unit_id": f"{shared_unit}",
                "weight": "2.5",
            },
            {
                "user_id": f"{coowner_b}",
                "unit_id": f"{shared_unit}",
                "weight": "2.5",
            },
            {
                "user_id": f"{user_c}",
                "unit_id": f"{single_unit_c}",
                "weight": "1.0",
            },
            {
                "user_id": f"{user_d}",
                "unit_id": f"{single_unit_d}",
                "weight": "1.0",
            },
            {
                "user_id": f"{silent_user}",
                "unit_id": f"{silent_unit}",
                "weight": "1.0",
            },
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == status.HTTP_200_OK

    casts_coowner_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "no", "unit_id": str(shared_unit)},
        headers=bearer(user_token(coowner_a)),
    )
    assert casts_coowner_a.status_code == status.HTTP_201_CREATED

    casts_user_c = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(single_unit_c)},
        headers=bearer(user_token(user_c)),
    )
    assert casts_user_c.status_code == status.HTTP_201_CREATED

    casts_user_d = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "no", "unit_id": str(single_unit_d)},
        headers=bearer(user_token(user_d)),
    )
    assert casts_user_d.status_code == status.HTTP_201_CREATED

    casts_coowner_b = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(coowner_b)),
    )
    assert casts_coowner_b.status_code == status.HTTP_201_CREATED

    withdraw_user_d = await client.delete(
        f"/motions/{motion_id}/ballots/{single_unit_d}",
        headers=bearer(user_token(user_d)),
    )

    assert withdraw_user_d.status_code == status.HTTP_204_NO_CONTENT

    withdraw_coowner_b = await client.delete(
        f"/motions/{motion_id}/ballots/{shared_unit}",
        headers=bearer(user_token(coowner_b)),
    )

    assert withdraw_coowner_b.status_code == status.HTTP_204_NO_CONTENT

    recasts_coowner_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(coowner_a)),
    )
    assert recasts_coowner_a.status_code == status.HTTP_201_CREATED

    seal = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )

    assert seal.status_code == status.HTTP_200_OK, seal.text

    decision = await db_session.scalar(
        select(Decision).where(Decision.motion_id == motion_id)
    )

    assert decision is not None

    assert decision.tally_yes == Decimal("3.5000")
    assert decision.tally_no == Decimal("0.0000")
    assert decision.quorum_met is True
    assert decision.outcome == Outcome.passed

    unit_d_receipt = await client.get(
        f"/motions/{motion_id}/receipt/{single_unit_d}",
        headers=bearer(service_token()),
    )
    assert unit_d_receipt.status_code == status.HTTP_404_NOT_FOUND

    published_roster = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )

    assert published_roster.status_code == status.HTTP_200_OK

    published_roster_data = cast(RosterResponseBody, published_roster.json())

    published_units = [
        e["unit_id"]
        for e in published_roster_data["entries"]
        if e["unit_id"] == str(shared_unit)
    ]
    assert len(published_units) == 1

    tally = await client.get(
        f"/motions/{motion_id}/tally", headers=bearer(service_token())
    )

    assert tally.status_code == status.HTTP_200_OK

    tally_data = cast(TallyResponseBody, tally.json())

    assert tally_data.keys() == {
        "motion_id",
        "outcome",
        "tally_yes",
        "tally_no",
        "quorum_met",
        "sealed_root",
        "leaf_count",
        "anchored_tx",
        "sealed_at",
        "signed_decision",
        "roster_root",
        "threshold",
        "quorum_basis",
        "quorum_threshold",
    }

    no_receipt = await client.get(
        f"/motions/{motion_id}/receipt/{silent_unit}",
        headers=bearer(service_token()),
    )

    assert no_receipt.status_code == status.HTTP_404_NOT_FOUND

    receipt = await client.get(
        f"/motions/{motion_id}/receipt/{shared_unit}",
        headers=bearer(service_token()),
    )

    assert receipt.status_code == status.HTTP_200_OK

    receipt_data = cast(ReceiptResponseBody, receipt.json())

    assert receipt_data["choice"] == "yes"
    assert receipt_data["weight"] == "2.5000"

    leaf = rebuild_leaf(receipt_data)
    built = fold_path(
        leaf,
        receipt_data["leaf_index"],
        receipt_data["leaf_count"],
        [bytes.fromhex(p) for p in receipt_data["merkle_path"]],
    ).hex()

    assert built == receipt_data["sealed_root"]
