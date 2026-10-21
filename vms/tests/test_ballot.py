import asyncio
import uuid
from collections.abc import Coroutine
from datetime import UTC, datetime, timedelta, tzinfo
from decimal import Decimal
from typing import Callable, Protocol, cast

import jwt
import pytest
import pytest_asyncio
from fastapi import status
from httpx import AsyncClient, Response
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
)

from app.auth import Claims
from app.deps import CHALLENGE_INVALID_TOKEN
from app.fixtures import FIXTURE_ROSTER
from app.merkle import merkle_root
from app.models import (
    BallotEvent,
    Choice,
    Motion,
    MotionStatus,
    QuorumBasis,
    RosterCommitment,
    RosterEntry,
)
from app.queries import get_live_ballots, lock_motion
from app.routers import motion as motion_router
from app.schemas import RosterRow
from tests.auth_helpers import DEFAULT_EXP_DELTA, bearer, service_token, user_token
from tests.conftest import MakeMotion
from tests.merkle_helpers import rebuild_leaf, rebuild_policy_leaf, rebuild_roster_leaf
from tests.payloads import (
    BallotReceiptResponseBody,
    MotionPayload,
    ReceiptResponseBody,
    TallyResponseBody,
)
from verifier import fold_path


async def test_cast_ballot_without_auth_header(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion()

    r = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": "096146e0-9d0c-4c91-853f-e7222a47c215"},
    )

    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == 'Bearer realm="voting-engine"'


async def test_cast_ballot_with_unreadable_token(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion()
    r = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
        headers=bearer("unreadable"),
    )

    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == (
        'Bearer realm="voting-engine", error="invalid_token", '
        'error_description="The access token is invalid"'
    )


async def test_cast_ballot_user_not_on_roster(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion()
    r = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
        headers=bearer(user_token("a9ebc986-de7f-4a73-8915-c03ab41c0d46")),
    )

    assert r.status_code == status.HTTP_403_FORBIDDEN
    assert r.json()["detail"] == "voter is not authorized"


async def test_cast_ballot_auth_checked_first(client: AsyncClient):
    r = await client.post(
        "/motions/bb98ad08-ce56-44c9-9964-8af2d79ba57f/ballots",
        json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
    )

    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == 'Bearer realm="voting-engine"'


async def test_shared_unit_override(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    shared_unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user_a = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user_b = uuid.UUID("bbcc28bc-7370-4410-9b45-576b41a1c3cf")
    another_unit = uuid.UUID("3f858b99-5a25-49e4-a91f-194e4820db0b")
    user_c = uuid.UUID("99dcb02e-d560-471a-8b4b-3fd8c1a76050")

    roster = [
        RosterRow(user_id=user_a, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_b, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_c, unit_id=another_unit, weight=Decimal("1.0000")),
    ]
    motion = await make_motion(roster=roster)

    r_a1 = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_a)),
    )

    assert r_a1.status_code == status.HTTP_201_CREATED

    r_b1 = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "no", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_b)),
    )

    assert r_b1.status_code == status.HTTP_201_CREATED

    live_ballot_events = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events) == 1
    assert live_ballot_events[0].choice == Choice.no
    assert live_ballot_events[0].unit_id == shared_unit

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == shared_unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 2

    assert (
        all_ballot_events[0].weight
        == all_ballot_events[1].weight
        == roster[0].weight
        == roster[1].weight
        == Decimal("2.5000")
    )

    r_a2 = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_a)),
    )

    assert r_a2.status_code == status.HTTP_201_CREATED

    live_ballot_events = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events) == 1
    assert live_ballot_events[0].choice == Choice.yes

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == shared_unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 3
    assert r_a2.json()["leaf_hash"] == live_ballot_events[0].leaf_hash


async def test_receipt_does_not_identify_caster(
    client: AsyncClient, make_motion: MakeMotion
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("1.0000")),
    ]
    motion = await make_motion(roster=roster)

    r = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert r.status_code == status.HTTP_201_CREATED

    receipt = cast(BallotReceiptResponseBody, r.json())
    assert receipt.keys() == {"motion_id", "unit_id", "choice", "salt", "leaf_hash"}
    assert receipt["motion_id"] == str(motion.id)
    assert receipt["choice"] == Choice.yes
    assert receipt["unit_id"] == str(unit)
    assert len(receipt["salt"]) == 64
    assert len(receipt["leaf_hash"]) == 64


async def test_concurring_cast_is_noop(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    shared_unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user_a = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user_b = uuid.UUID("bbcc28bc-7370-4410-9b45-576b41a1c3cf")

    roster = [
        RosterRow(user_id=user_a, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_b, unit_id=shared_unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    r_a = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_a)),
    )

    assert r_a.status_code == status.HTTP_201_CREATED

    receipt_a = cast(BallotReceiptResponseBody, r_a.json())

    r_b = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_b)),
    )

    assert r_b.status_code == status.HTTP_200_OK

    receipt_b = cast(BallotReceiptResponseBody, r_b.json())

    assert receipt_a["salt"] == receipt_b["salt"]
    assert receipt_a["leaf_hash"] == receipt_b["leaf_hash"]

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == shared_unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 1


async def test_coowner_can_override_with_withdrawal(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    shared_unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user_a = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user_b = uuid.UUID("bbcc28bc-7370-4410-9b45-576b41a1c3cf")

    roster = [
        RosterRow(user_id=user_a, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_b, unit_id=shared_unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    a_casts_yes = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_a)),
    )

    assert a_casts_yes.status_code == status.HTTP_201_CREATED

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    b_withdraws = await client.delete(
        f"/motions/{motion.id}/ballots/{shared_unit}",
        headers=bearer(user_token(user_b)),
    )

    assert b_withdraws.status_code == status.HTTP_204_NO_CONTENT

    live_ballot_events_after_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_withdrawal) == 0

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent)
            .where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == shared_unit
            )
            .order_by(BallotEvent.cast_at)
        )
    ).all()

    assert len(all_ballot_events) == 2
    assert all_ballot_events[0].choice == Choice.yes
    assert all_ballot_events[1].choice == Choice.withdrawn


async def test_withdrawing_without_prior_ballot_is_noop(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    withdraws = await client.delete(
        f"/motions/{motion.id}/ballots/{unit}",
        headers=bearer(user_token(user)),
    )

    assert withdraws.status_code == status.HTTP_204_NO_CONTENT

    live_ballot_events_after_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_withdrawal) == 0

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 0


async def test_withdrawing_twice(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    casts_yes = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert casts_yes.status_code == status.HTTP_201_CREATED

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    withdraws = await client.delete(
        f"/motions/{motion.id}/ballots/{unit}",
        headers=bearer(user_token(user)),
    )

    assert withdraws.status_code == status.HTTP_204_NO_CONTENT

    live_ballot_events_after_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_withdrawal) == 0

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 2

    withdraws_again = await client.delete(
        f"/motions/{motion.id}/ballots/{unit}",
        headers=bearer(user_token(user)),
    )

    assert withdraws_again.status_code == status.HTTP_204_NO_CONTENT

    live_ballot_events_after_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_withdrawal) == 0

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 2


async def test_reentry_after_withdrawal(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    casts_yes = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert casts_yes.status_code == status.HTTP_201_CREATED

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    withdraws = await client.delete(
        f"/motions/{motion.id}/ballots/{unit}",
        headers=bearer(user_token(user)),
    )

    assert withdraws.status_code == status.HTTP_204_NO_CONTENT

    live_ballot_events_after_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_withdrawal) == 0

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 2

    casts_no = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "no", "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert casts_no.status_code == status.HTTP_201_CREATED

    live_ballot_events_after_reentry = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_reentry) == 1
    assert live_ballot_events_after_reentry[0].choice == Choice.no

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 3


async def test_withdrawal_without_header(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    casts_yes = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert casts_yes.status_code == status.HTTP_201_CREATED

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    withdraws = await client.delete(
        f"/motions/{motion.id}/ballots/{unit}",
    )

    assert withdraws.status_code == status.HTTP_401_UNAUTHORIZED
    assert withdraws.headers["WWW-Authenticate"] == 'Bearer realm="voting-engine"'

    live_ballot_events_after_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_after_withdrawal) == 1

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 1


@pytest.mark.parametrize(("choice"), [("abstain"), (Choice.withdrawn), ("")])
async def test_rejected_choices(
    client: AsyncClient, make_motion: MakeMotion, choice: Choice
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    casts_wrong_choice = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": choice, "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert casts_wrong_choice.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


# Pydantic ignores unknown fields by default.
# With extra="forbid" such request returns 422.
# Prior to introducing a multiple unit ownership cast/withdraw
# this test had used "unit_id" as an ignored field.


async def test_user_id_in_body_is_ignored(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user2 = uuid.UUID("0174a238-0512-4c60-bd39-d8aa678180fc")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    casts_for_unit_a = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(unit), "user_id": str(user2)},
        headers=bearer(user_token(user)),
    )

    assert casts_for_unit_a.status_code == status.HTTP_201_CREATED

    live_ballot_events = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events) == 1
    assert live_ballot_events[0].unit_id == unit

    all_ballot_events_for_unit_a = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit
            )
        )
    ).all()

    assert len(all_ballot_events_for_unit_a) == 1


@pytest.mark.parametrize(
    ("motion_status"),
    [
        (MotionStatus.sealing),
        (MotionStatus.sealed),
        (MotionStatus.anchoring),
    ],
)
async def test_cast_and_withdraw_against_not_open_motion(
    make_motion: MakeMotion, motion_status: MotionStatus, client: AsyncClient
):
    unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster, motion_status=motion_status)

    casts_against_not_open_motion = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(unit)},
        headers=bearer(user_token(user)),
    )

    assert casts_against_not_open_motion.status_code == status.HTTP_409_CONFLICT

    withdraws_against_not_open_motion = await client.delete(
        f"/motions/{motion.id}/ballots/{unit}",
        headers=bearer(user_token(user)),
    )

    assert withdraws_against_not_open_motion.status_code == status.HTTP_409_CONFLICT


async def test_seq_breaks_cast_at_tie(
    make_motion: MakeMotion, db_session: AsyncSession
):
    shared_unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user_a = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user_b = uuid.UUID("bbcc28bc-7370-4410-9b45-576b41a1c3cf")

    roster = [
        RosterRow(user_id=user_a, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_b, unit_id=shared_unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)
    tie = datetime.now(tz=UTC)

    first = BallotEvent(
        motion_id=motion.id,
        unit_id=shared_unit,
        choice=Choice.yes,
        weight=Decimal("2.5000"),
        salt="salt",
        leaf_hash="hash",
        cast_at=tie,
    )
    db_session.add(first)
    await db_session.flush()

    second = BallotEvent(
        motion_id=motion.id,
        unit_id=shared_unit,
        choice=Choice.no,
        weight=Decimal("2.5000"),
        salt="salt",
        leaf_hash="hash",
        cast_at=tie,
    )
    db_session.add(second)
    await db_session.flush()

    await db_session.commit()

    live = await get_live_ballots(motion.id, db_session)
    assert len(live) == 1
    assert live[0].cast_at == tie
    assert live[0].choice == Choice.no
    assert live[0].seq > first.seq


async def test_cast_on_tie(
    make_motion: MakeMotion, db_session: AsyncSession, client: AsyncClient
):
    shared_unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user_a = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user_b = uuid.UUID("bbcc28bc-7370-4410-9b45-576b41a1c3cf")

    roster = [
        RosterRow(user_id=user_a, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_b, unit_id=shared_unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)
    tie = datetime.now(tz=UTC)

    first = BallotEvent(
        motion_id=motion.id,
        unit_id=shared_unit,
        choice=Choice.yes,
        weight=Decimal("2.5000"),
        salt="salt",
        leaf_hash="hash",
        cast_at=tie,
    )
    db_session.add(first)
    await db_session.flush()

    second = BallotEvent(
        motion_id=motion.id,
        unit_id=shared_unit,
        choice=Choice.no,
        weight=Decimal("2.5000"),
        salt="salt",
        leaf_hash="hash",
        cast_at=tie,
    )
    db_session.add(second)
    await db_session.flush()

    await db_session.commit()

    cast_a = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "no", "unit_id": str(shared_unit)},
        headers=bearer(user_token(user_a)),
    )

    assert cast_a.status_code == status.HTTP_200_OK

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == shared_unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 2


async def test_withdraw_on_tie(
    make_motion: MakeMotion, db_session: AsyncSession, client: AsyncClient
):
    shared_unit = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    user_a = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")
    user_b = uuid.UUID("bbcc28bc-7370-4410-9b45-576b41a1c3cf")

    roster = [
        RosterRow(user_id=user_a, unit_id=shared_unit, weight=Decimal("2.5000")),
        RosterRow(user_id=user_b, unit_id=shared_unit, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)
    tie = datetime.now(tz=UTC)

    first = BallotEvent(
        motion_id=motion.id,
        unit_id=shared_unit,
        choice=Choice.withdrawn,
        weight=Decimal("2.5000"),
        salt="salt",
        leaf_hash="hash",
        cast_at=tie,
    )
    db_session.add(first)
    await db_session.flush()

    second = BallotEvent(
        motion_id=motion.id,
        unit_id=shared_unit,
        choice=Choice.yes,
        weight=Decimal("2.5000"),
        salt="salt",
        leaf_hash="hash",
        cast_at=tie,
    )
    db_session.add(second)
    await db_session.flush()

    await db_session.commit()

    delete_a = await client.delete(
        f"/motions/{motion.id}/ballots/{shared_unit}",
        headers=bearer(user_token(user_a)),
    )

    assert delete_a.status_code == status.HTTP_204_NO_CONTENT

    live = await get_live_ballots(motion.id, db_session)

    assert len(live) == 0


async def test_lock_motion_sees_committed_status_change(
    make_motion: MakeMotion, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion = await make_motion()
    async with sessionmaker_factory() as s1:
        motion = await s1.scalar(select(Motion).where(Motion.id == motion.id))
        assert motion is not None
        async with sessionmaker_factory() as s2:
            _ = await s2.execute(
                update(Motion)
                .where(Motion.id == motion.id)
                .values(motion_status=MotionStatus.sealing)
            )
            _ = await s2.commit()
        _ = await lock_motion(motion_id=motion.id, session=s1)
        assert motion.motion_status == MotionStatus.sealing


class ExpiredUnderLock(Protocol):
    async def __call__(
        self,
        *,
        precast: bool,
        request: Callable[[uuid.UUID, str], Coroutine[object, object, Response]],
    ) -> tuple[Motion, Response]: ...


@pytest_asyncio.fixture
async def expired_under_lock(
    monkeypatch: pytest.MonkeyPatch,
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    make_motion: MakeMotion,
) -> ExpiredUnderLock:
    async def _run(
        *,
        precast: bool,
        request: Callable[[uuid.UUID, str], Coroutine[object, object, Response]],
    ) -> tuple[Motion, Response]:
        motion = await make_motion()
        user = FIXTURE_ROSTER[0].user_id

        if precast:
            precast_response = await client.post(
                f"/motions/{motion.id}/ballots",
                json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
                headers=bearer(user_token(user)),
            )
            assert precast_response.status_code == status.HTTP_201_CREATED

        monkeypatch.setattr(motion_router, "JWT_LEEWAY", timedelta(0))

        async with sessionmaker_factory() as competitor:
            _ = await competitor.execute(
                select(RosterEntry)
                .where(RosterEntry.motion_id == motion.id, RosterEntry.user_id == user)
                .with_for_update()
            )
            task = asyncio.create_task(
                request(
                    motion.id, user_token(user, exp_delta=timedelta(milliseconds=300))
                )
            )
            await asyncio.sleep(0.5)
            await competitor.commit()
            return motion, await task

    return _run


def assert_invalid_token(r: Response):
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.json()["detail"] == "invalid_token"
    assert r.headers["WWW-Authenticate"] == CHALLENGE_INVALID_TOKEN


async def test_expired_token_on_withdraw_returns_401(
    expired_under_lock: ExpiredUnderLock,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    client: AsyncClient,
):
    motion, r = await expired_under_lock(
        precast=True,
        request=lambda id, tok: client.delete(
            f"/motions/{id}/ballots/{FIXTURE_ROSTER[0].unit_id}", headers=bearer(tok)
        ),
    )
    assert_invalid_token(r)
    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(
                    BallotEvent.motion_id == motion.id,
                    BallotEvent.unit_id == FIXTURE_ROSTER[0].unit_id,
                )
            )
        ).all()
        assert len(ballots) == 1
        assert ballots[0].choice == Choice.yes


async def test_expired_token_returns_401(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    expired_under_lock: ExpiredUnderLock,
):
    motion, r = await expired_under_lock(
        precast=False,
        request=lambda id, tok: client.post(
            f"/motions/{id}/ballots",
            json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
            headers=bearer(tok),
        ),
    )
    assert_invalid_token(r)

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(
                    BallotEvent.unit_id == FIXTURE_ROSTER[0].unit_id,
                    BallotEvent.motion_id == motion.id,
                )
            )
        ).all()
        assert ballots == []


class AtPostLockClock(Protocol):
    async def __call__(
        self,
        *,
        precast: bool,
        exp_delta: timedelta,
        after_exp: timedelta,
        request: Callable[[uuid.UUID, str], Coroutine[object, object, Response]],
    ) -> tuple[Response, int]: ...


@pytest_asyncio.fixture
async def at_post_lock_clock(
    monkeypatch: pytest.MonkeyPatch,
    client: AsyncClient,
    make_motion: MakeMotion,
) -> AtPostLockClock:
    async def _run(
        *,
        precast: bool,
        exp_delta: timedelta,
        after_exp: timedelta,
        request: Callable[[uuid.UUID, str], Coroutine[object, object, Response]],
    ) -> tuple[Response, int]:
        motion = await make_motion()
        user = FIXTURE_ROSTER[0].user_id
        if precast:
            precast_response = await client.post(
                f"/motions/{motion.id}/ballots",
                json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
                headers=bearer(user_token(user)),
            )
            assert precast_response.status_code == status.HTTP_201_CREATED
        token = user_token(user, exp_delta=exp_delta)
        exp = datetime.fromtimestamp(
            cast(
                Claims,
                cast(object, jwt.decode(token, options={"verify_signature": False})),
            )["exp"],
            tz=UTC,
        )
        reads = 0

        class FrozenClock:
            @staticmethod
            def now(tz: tzinfo | None = None) -> datetime:
                nonlocal reads
                reads += 1
                return (exp + after_exp).astimezone(tz)

        monkeypatch.setattr(motion_router, "datetime", FrozenClock)

        response = await request(motion.id, token)
        return response, reads

    return _run


TOKENS = pytest.mark.parametrize(
    ("exp_delta", "after_exp", "accepted"),
    [
        (timedelta(seconds=-25), timedelta(seconds=29.5), True),
        (DEFAULT_EXP_DELTA, timedelta(seconds=29.5), True),
        (DEFAULT_EXP_DELTA, timedelta(seconds=30.5), False),
    ],
    ids=["final-window", "late", "expired"],
)


@TOKENS
async def test_a_first_cast_at_the_post_lock_edge(
    at_post_lock_clock: AtPostLockClock,
    client: AsyncClient,
    exp_delta: timedelta,
    after_exp: timedelta,
    accepted: bool,
):
    response, reads = await at_post_lock_clock(
        precast=False,
        exp_delta=exp_delta,
        after_exp=after_exp,
        request=lambda id, tok: client.post(
            f"/motions/{id}/ballots",
            json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
            headers=bearer(tok),
        ),
    )
    assert reads == 1
    if accepted:
        assert response.status_code == status.HTTP_201_CREATED
    else:
        assert_invalid_token(response)


@TOKENS
async def test_a_withdrawal_at_the_post_lock_edge(
    at_post_lock_clock: AtPostLockClock,
    client: AsyncClient,
    exp_delta: timedelta,
    after_exp: timedelta,
    accepted: bool,
):
    response, reads = await at_post_lock_clock(
        precast=True,
        exp_delta=exp_delta,
        after_exp=after_exp,
        request=lambda id, tok: client.delete(
            f"/motions/{id}/ballots/{FIXTURE_ROSTER[0].unit_id}",
            headers=bearer(tok),
        ),
    )
    assert reads == 1
    if accepted:
        assert response.status_code == status.HTTP_204_NO_CONTENT
    else:
        assert_invalid_token(response)


async def test_cast_403s_for_unit_the_caller_does_not_hold(
    client: AsyncClient, make_motion: MakeMotion
):
    user = uuid.uuid4()
    held_unit = uuid.uuid4()
    other_unit = uuid.uuid4()

    roster = [
        RosterRow(user_id=user, unit_id=held_unit, weight=Decimal("1.0000")),
        RosterRow(user_id=uuid.uuid4(), unit_id=other_unit, weight=Decimal("1.0000")),
    ]
    motion = await make_motion(roster=roster)

    r = await client.post(
        f"/motions/{motion.id}/ballots",
        json={"choice": "yes", "unit_id": str(other_unit)},
        headers=bearer(user_token(user)),
    )
    assert r.status_code == status.HTTP_403_FORBIDDEN
    assert r.json()["detail"] == "voter is not authorized for this unit"


async def test_withdraw_403s_for_unit_the_caller_does_not_hold(
    client: AsyncClient, make_motion: MakeMotion
):
    user = uuid.uuid4()
    held_unit = uuid.uuid4()
    other_unit = uuid.uuid4()

    roster = [
        RosterRow(user_id=user, unit_id=held_unit, weight=Decimal("1.0000")),
        RosterRow(user_id=uuid.uuid4(), unit_id=other_unit, weight=Decimal("1.0000")),
    ]
    motion = await make_motion(roster=roster)

    r = await client.delete(
        f"/motions/{motion.id}/ballots/{other_unit}",
        headers=bearer(user_token(user)),
    )
    assert r.status_code == status.HTTP_403_FORBIDDEN
    assert r.json()["detail"] == "voter is not authorized for this unit"


@pytest.mark.usefixtures("chain")
async def test_two_unit_owner_casts_differently_and_both_leaves_seal(
    client: AsyncClient,
):

    motion_id = uuid.uuid4()
    owner = uuid.uuid4()
    unit_a = uuid.uuid4()
    unit_b = uuid.uuid4()

    payload: MotionPayload = {
        "id": f"{motion_id}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": str(owner),
                "unit_id": str(unit_a),
                "weight": "1.0000",
            },
            {
                "user_id": str(owner),
                "unit_id": str(unit_b),
                "weight": "1.0000",
            },
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    cast_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(unit_a)},
        headers=bearer(user_token(owner)),
    )
    assert cast_a.status_code == status.HTTP_201_CREATED

    cast_a = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "no", "unit_id": str(unit_b)},
        headers=bearer(user_token(owner)),
    )
    assert cast_a.status_code == status.HTTP_201_CREATED

    seal = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert seal.status_code == status.HTTP_200_OK

    for unit, expected_choice in ((unit_a, "yes"), (unit_b, "no")):
        receipt = await client.get(
            f"/motions/{motion_id}/receipt/{unit}", headers=bearer(service_token())
        )
        assert receipt.status_code == status.HTTP_200_OK
        data = cast(ReceiptResponseBody, receipt.json())
        assert data["choice"] == expected_choice

        leaf = rebuild_leaf(data)
        built = fold_path(
            leaf,
            data["leaf_index"],
            data["leaf_count"],
            [bytes.fromhex(p) for p in data["merkle_path"]],
        ).hex()
        assert built == data["sealed_root"]


@pytest.mark.usefixtures("chain")
async def test_single_unit_roster_root_and_tally_unaffected_by_multi_unit_support(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion_id = uuid.uuid4()
    voter = uuid.uuid4()
    unit = uuid.uuid4()
    weight = Decimal("1.0000")

    payload: MotionPayload = {
        "id": str(motion_id),
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {"user_id": str(voter), "unit_id": str(unit), "weight": str(weight)}
        ],
    }
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK

    expected_root = merkle_root(
        [
            rebuild_roster_leaf(str(motion_id), str(unit), str(weight)),
            rebuild_policy_leaf(
                str(motion_id),
                "0.5000",
                QuorumBasis.headcount,
                "0.5000",
            ),
        ]
    )

    async with sessionmaker_factory() as checker:
        commitment = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert commitment is not None
        assert bytes.fromhex(commitment.merkle_root) == expected_root

    vote = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(unit)},
        headers=bearer(user_token(voter)),
    )
    assert vote.status_code == status.HTTP_201_CREATED

    seal = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert seal.status_code == status.HTTP_200_OK

    tally = await client.get(
        f"/motions/{motion_id}/tally", headers=bearer(service_token())
    )
    assert tally.status_code == status.HTTP_200_OK
    data = cast(TallyResponseBody, tally.json())
    assert data["tally_yes"] == "1.0000"
    assert data["tally_no"] == "0.0000"
    assert data["quorum_met"] is True
    assert data["outcome"] == "passed"


@pytest.mark.usefixtures("chain")
async def test_open_422s_on_duplicate_user_unit_pair(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion_id = uuid.uuid4()
    user = uuid.uuid4()
    unit = uuid.uuid4()

    payload: MotionPayload = {
        "id": str(motion_id),
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {"user_id": str(user), "unit_id": str(unit), "weight": "1.0000"},
            {"user_id": str(user), "unit_id": str(unit), "weight": "1.0000"},
        ],
    }
    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
    assert r.json()["detail"] == "duplicate user-unit in roster"

    async with sessionmaker_factory() as checker:
        entries = (
            await checker.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        assert not entries
