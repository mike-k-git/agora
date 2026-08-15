import uuid
from decimal import Decimal
from typing import Any

from fastapi import status
from sqlalchemy import select

from app.merkle import WEIGHT_QUANT
from app.models import RosterEntry
from tests.auth_helpers import bearer, erasure_token, service_token, user_token


def _open_motion_payload(motion_id: uuid.UUID) -> dict[str, Any]:
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    return {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": "1.0000",
            },
        ],
    }


def _account_erased_payload(
    *,
    subject_id: uuid.UUID,
    erased_at: str = "2026-08-11T10:00:00.000Z",
    type: str = "core.account-erased.v1",
    schema_version: int = 1,
) -> dict[str, Any]:
    return {
        "type": type,
        "schemaVersion": schema_version,
        "subjectId": str(subject_id),
        "erasedAt": erased_at,
    }


async def test_service_token_returns_401(client, auth_keys):
    account_erased_payload = _account_erased_payload(subject_id=uuid.uuid4())
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(service_token()),
    )
    assert r.status_code == status.HTTP_401_UNAUTHORIZED


async def test_erasure_token_returns_204(client, auth_keys):
    account_erased_payload = _account_erased_payload(subject_id=uuid.uuid4())
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_204_NO_CONTENT


async def test_record_erasure_auth_checked_first(client):
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json={},
    )

    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == 'Bearer realm="voting-engine"'


async def test_erasure_token_is_not_valid_for_motion_open_and_seal(
    client, auth_keys, chain
):
    motion_id = uuid.uuid4()
    open_motion_payload = _open_motion_payload(motion_id)

    r1 = await client.post(
        "/motions/open", json=open_motion_payload, headers=bearer(erasure_token())
    )

    assert r1.status_code == status.HTTP_401_UNAUTHORIZED
    assert (
        r1.headers["WWW-Authenticate"]
        == 'Bearer realm="voting-engine", error="invalid_token", '
        'error_description="The access token is invalid"'
    )

    r2 = await client.post(
        "/motions/open", json=open_motion_payload, headers=bearer(service_token())
    )

    assert r2.status_code == status.HTTP_200_OK

    r3 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(erasure_token())
    )

    assert r3.status_code == status.HTTP_401_UNAUTHORIZED
    assert (
        r3.headers["WWW-Authenticate"]
        == 'Bearer realm="voting-engine", error="invalid_token", '
        'error_description="The access token is invalid"'
    )


async def test_reject_uppercase_subject_id(client, auth_keys):
    account_erased_payload = _account_erased_payload(subject_id=uuid.uuid4())
    account_erased_payload["subjectId"] = account_erased_payload["subjectId"].upper()
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_reject_uppercase_event_id(client, auth_keys):
    account_erased_payload = _account_erased_payload(subject_id=uuid.uuid4())
    r = await client.put(
        f"/internal/v1/account-erasures/{str(uuid.uuid4()).upper()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_reject_malformatted_erased_at(client, auth_keys):
    account_erased_payload = _account_erased_payload(subject_id=uuid.uuid4())
    account_erased_payload["erasedAt"] = "2026-08-11T10:00:00Z"
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_reject_invalid_erased_at(client, auth_keys):
    account_erased_payload = _account_erased_payload(subject_id=uuid.uuid4())
    account_erased_payload["erasedAt"] = "2026-13-45T99:99:99.999Z"
    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_identical_replay_returns_204(make_tombstone, client, auth_keys):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()
    await make_tombstone(event_id=event_id, subject_id=subject_id)

    account_erased_payload = _account_erased_payload(subject_id=subject_id)

    r = await client.put(
        f"/internal/v1/account-erasures/{event_id}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_204_NO_CONTENT


async def test_same_event_id_different_tuple_returns_409(
    make_tombstone, client, auth_keys
):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()
    await make_tombstone(event_id=event_id, subject_id=subject_id)

    account_erased_payload = _account_erased_payload(
        subject_id=subject_id, erased_at="2026-08-11T10:00:00.001Z"
    )

    r = await client.put(
        f"/internal/v1/account-erasures/{event_id}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "event_id_conflict"


async def test_new_event_id_for_tombstoned_subject_returns_409(
    make_tombstone, client, auth_keys
):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()
    await make_tombstone(event_id=event_id, subject_id=subject_id)

    account_erased_payload = _account_erased_payload(subject_id=subject_id)

    r = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "subject_already_erased"


async def test_erasure_touches_only_roster_user_id(
    client, auth_keys, sessionmaker_factory, chain
):
    motion_id = uuid.uuid4()
    open_motion_payload = _open_motion_payload(motion_id)
    user = uuid.UUID(open_motion_payload["roster"][0]["user_id"])

    r1 = await client.post(
        "/motions/open", json=open_motion_payload, headers=bearer(service_token())
    )
    assert r1.status_code == status.HTTP_200_OK

    r2 = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user)),
    )
    assert r2.status_code == status.HTTP_201_CREATED

    r3 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert r3.status_code == status.HTTP_200_OK

    tally_before = await client.get(
        f"/motions/{motion_id}/tally", headers=bearer(service_token())
    )
    assert tally_before.status_code == status.HTTP_200_OK

    roster_before = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )
    assert roster_before.status_code == status.HTTP_200_OK

    receipt_before = await client.get(
        f"/motions/{motion_id}/receipt/{open_motion_payload["roster"][0]["unit_id"]}",
        headers=bearer(service_token()),
    )
    assert receipt_before.status_code == status.HTTP_200_OK

    account_erased_payload = _account_erased_payload(subject_id=user)
    r4 = await client.put(
        f"/internal/v1/account-erasures/{uuid.uuid4()}",
        json=account_erased_payload,
        headers=bearer(erasure_token()),
    )
    assert r4.status_code == status.HTTP_204_NO_CONTENT

    tally_after = (
        await client.get(f"/motions/{motion_id}/tally", headers=bearer(service_token()))
    ).json()

    roster_after = (
        await client.get(
            f"/motions/{motion_id}/roster", headers=bearer(service_token())
        )
    ).json()

    receipt_after = (
        await client.get(
            f"/motions/{motion_id}/receipt/{open_motion_payload["roster"][0]["unit_id"]}",
            headers=bearer(service_token()),
        )
    ).json()

    assert tally_after == tally_before.json()
    assert roster_after == roster_before.json()
    assert receipt_after == receipt_before.json()

    async with sessionmaker_factory() as s:
        erased_user_rows = (
            await s.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id
                    == uuid.UUID(open_motion_payload["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(erased_user_rows) == 1
        assert erased_user_rows[0].user_id is None
        assert erased_user_rows[0].weight == Decimal(
            open_motion_payload["roster"][0]["weight"]
        ).quantize(WEIGHT_QUANT)

        kept_user_rows = (
            await s.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id
                    == uuid.UUID(open_motion_payload["roster"][1]["unit_id"]),
                )
            )
        ).all()
        assert len(kept_user_rows) == 1
        assert kept_user_rows[0].user_id == uuid.UUID(
            open_motion_payload["roster"][1]["user_id"]
        )
        assert kept_user_rows[0].weight == Decimal(
            open_motion_payload["roster"][1]["weight"]
        ).quantize(WEIGHT_QUANT)
