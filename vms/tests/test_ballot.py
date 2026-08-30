import asyncio
import uuid
from collections.abc import Coroutine
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Callable, Protocol, cast

import pytest
import pytest_asyncio
from fastapi import status
from httpx import AsyncClient, Response
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.deps import CHALLENGE_INVALID_TOKEN
from app.fixtures import FIXTURE_ROSTER
from app.models import BallotEvent, Choice, Motion, MotionStatus, RosterEntry
from app.queries import get_live_ballots, lock_motion
from app.routers import motion as motion_router
from app.schemas import RosterRow
from tests.auth_helpers import bearer, user_token
from tests.conftest import MakeMotion
from tests.payloads import BallotReceiptResponseBody


async def test_cast_ballot_without_auth_header(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion()

    r = await client.post(f"/motions/{motion.id!s}/ballots", json={"choice": "yes"})

    assert r.status_code == 401
    assert r.headers["WWW-Authenticate"] == 'Bearer realm="voting-engine"'


async def test_cast_ballot_with_unreadable_token(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion()
    r = await client.post(
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer("unreadable"),
    )

    assert r.status_code == 401
    assert r.headers["WWW-Authenticate"] == (
        'Bearer realm="voting-engine", error="invalid_token", '
        'error_description="The access token is invalid"'
    )


async def test_cast_ballot_user_not_on_roster(
    client: AsyncClient, make_motion: MakeMotion
):
    motion = await make_motion()
    r = await client.post(
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token("a9ebc986-de7f-4a73-8915-c03ab41c0d46")),
    )

    assert r.status_code == 403


async def test_cast_ballot_auth_checked_first(client: AsyncClient):
    r = await client.post(
        "/motions/bb98ad08-ce56-44c9-9964-8af2d79ba57f/ballots", json={"choice": "yes"}
    )

    assert r.status_code == 401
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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_a)),
    )

    assert r_a1.status_code == 201

    r_b1 = await client.post(
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "no"},
        headers=bearer(user_token(user_b)),
    )

    assert r_b1.status_code == 201

    live_ballot_events = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events) == 1
    assert live_ballot_events[0].choice == Choice.no
    assert live_ballot_events[0].user_id == user_b
    assert live_ballot_events[0].unit_id == shared_unit

    all_ballot_events = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == shared_unit
            )
        )
    ).all()

    assert len(all_ballot_events) == 2
    assert all_ballot_events[0].user_id != all_ballot_events[1].user_id

    assert (
        all_ballot_events[0].weight
        == all_ballot_events[1].weight
        == roster[0].weight
        == roster[1].weight
        == Decimal("2.5000")
    )

    r_a2 = await client.post(
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_a)),
    )

    assert r_a2.status_code == 201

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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user)),
    )

    assert r.status_code == 201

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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_a)),
    )

    assert r_a.status_code == 201

    receipt_a = cast(BallotReceiptResponseBody, r_a.json())

    r_b = await client.post(
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_a)),
    )

    assert r_b.status_code == 200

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
    assert all_ballot_events[0].user_id == user_a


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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user_a)),
    )

    assert a_casts_yes.status_code == 201

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    b_withdraws = await client.delete(
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user_b)),
    )

    assert b_withdraws.status_code == 204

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
    assert all_ballot_events[0].user_id == user_a
    assert all_ballot_events[0].choice == Choice.yes
    assert all_ballot_events[1].choice == Choice.withdrawn
    assert all_ballot_events[1].user_id == user_b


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
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user)),
    )

    assert withdraws.status_code == 204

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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user)),
    )

    assert casts_yes.status_code == 201

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    withdraws = await client.delete(
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user)),
    )

    assert withdraws.status_code == 204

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
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user)),
    )

    assert withdraws_again.status_code == 204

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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user)),
    )

    assert casts_yes.status_code == 201

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    withdraws = await client.delete(
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user)),
    )

    assert withdraws.status_code == 204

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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "no"},
        headers=bearer(user_token(user)),
    )

    assert casts_no.status_code == 201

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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user)),
    )

    assert casts_yes.status_code == 201

    live_ballot_events_before_withdrawal = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events_before_withdrawal) == 1
    assert live_ballot_events_before_withdrawal[0].choice == Choice.yes

    withdraws = await client.delete(
        f"/motions/{motion.id!s}/ballots",
    )

    assert withdraws.status_code == 401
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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": choice},
        headers=bearer(user_token(user)),
    )

    assert casts_wrong_choice.status_code == 422


# Pydantic ignores unknown fields by default.
# With extra="forbid" such request returns 422.


async def test_unit_id_in_body_is_ignored(
    client: AsyncClient, make_motion: MakeMotion, db_session: AsyncSession
):
    unit_a = uuid.UUID("fd7c651c-498a-4abc-b4d2-1034cc229188")
    unit_b = uuid.UUID("5a7e5bdb-b640-49b0-9570-2a3c3db46fba")
    user = uuid.UUID("c343f904-d666-40aa-93cf-35a439a8bd0d")

    roster = [
        RosterRow(user_id=user, unit_id=unit_a, weight=Decimal("2.5000")),
    ]
    motion = await make_motion(roster=roster)

    casts_for_unit_a = await client.post(
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes", "unit_id": str(unit_b)},
        headers=bearer(user_token(user)),
    )

    assert casts_for_unit_a.status_code == 201

    live_ballot_events = await get_live_ballots(motion.id, db_session)

    assert len(live_ballot_events) == 1
    assert live_ballot_events[0].unit_id == unit_a

    all_ballot_events_for_unit_a = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit_a
            )
        )
    ).all()

    assert len(all_ballot_events_for_unit_a) == 1

    all_ballot_events_for_unit_b = (
        await db_session.scalars(
            select(BallotEvent).where(
                BallotEvent.motion_id == motion.id, BallotEvent.unit_id == unit_b
            )
        )
    ).all()

    assert len(all_ballot_events_for_unit_b) == 0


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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "yes"},
        headers=bearer(user_token(user)),
    )

    assert casts_against_not_open_motion.status_code == 409

    withdraws_against_not_open_motion = await client.delete(
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user)),
    )

    assert withdraws_against_not_open_motion.status_code == 409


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
        user_id=user_a,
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
        user_id=user_b,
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
        user_id=user_a,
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
        user_id=user_b,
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
        f"/motions/{motion.id!s}/ballots",
        json={"choice": "no"},
        headers=bearer(user_token(user_a)),
    )

    assert cast_a.status_code == 200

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
        user_id=user_a,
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
        user_id=user_b,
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
        f"/motions/{motion.id!s}/ballots",
        headers=bearer(user_token(user_a)),
    )

    assert delete_a.status_code == 204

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
                json={"choice": "yes"},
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
            f"/motions/{id}/ballots", headers=bearer(tok)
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
            json={"choice": "yes"},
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
