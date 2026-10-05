import asyncio
import uuid
from collections.abc import Coroutine
from copy import deepcopy
from decimal import Decimal
from typing import Callable, NamedTuple, Protocol

import pytest
import pytest_asyncio
from fastapi import status
from httpx import AsyncClient, Response
from sqlalchemy import column, func, select, table, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider
from web3.types import TxReceipt

from app import chain as real_chain
from app.deps import CHALLENGE_INVALID_TOKEN
from app.merkle import DECIMAL_QUANT
from app.models import (
    BallotEvent,
    Choice,
    Decision,
    ErasedSubject,
    Motion,
    RosterCommitment,
    RosterEntry,
)
from app.queries import lock_tombstones, tombstoned_subjects
from tests.auth_helpers import (
    ERASURE_PRIVATE_KEY,
    SERVICE_PRIVATE_KEY,
    bearer,
    erasure_token,
    service_token,
    user_token,
)
from tests.conftest import MakeTombstone, commit_stub
from tests.contract.loader import load_token, sign
from tests.payloads import MotionPayload, RosterEntryPayload, open_motion_payload

_ERASURE_TEMPLATE = load_token("erasure")

_ACTIVITY = table(
    "pg_stat_activity",
    column("datname"),
    column("wait_event_type"),
)


async def lock_waits(sessionmaker_factory: async_sessionmaker[AsyncSession]) -> int:
    async with sessionmaker_factory() as probe:
        locks = await probe.scalar(
            select(func.count())
            .select_from(_ACTIVITY)
            .where(
                _ACTIVITY.c.datname == func.current_database(),
                _ACTIVITY.c.wait_event_type == "Lock",
            )
        )
        return locks or 0


class PutErasure(Protocol):
    async def __call__(
        self,
        *,
        subject_id: uuid.UUID | str = ...,
        event_id: uuid.UUID | str = ...,
        token: Callable[[], str] = ...,
        has_payload: bool = ...,
        has_token: bool = ...,
        erased_at: str = ...,
        type: str = ...,
        schema_version: int = ...,
        extra: dict[str, object] | None = ...,
    ) -> Response: ...


@pytest_asyncio.fixture
async def put_erasure(client: AsyncClient) -> PutErasure:
    async def _put(
        *,
        subject_id: uuid.UUID | str = "6b773d03-0649-4309-8b49-6c99034d0d29",
        event_id: uuid.UUID | str = "8bea62a2-cc3f-4b5a-a24f-b5f69226583b",
        token: Callable[[], str] = erasure_token,
        has_payload: bool = True,
        has_token: bool = True,
        erased_at: str = "2026-08-11T10:00:00.000Z",
        type: str = "core.account-erased.v1",
        schema_version: int = 1,
        extra: dict[str, object] | None = None,
    ) -> Response:
        payload = (
            {}
            if not has_payload
            else {
                "type": type,
                "schemaVersion": schema_version,
                "subjectId": str(subject_id),
                "erasedAt": erased_at,
            }
            | (extra or {})
        )
        headers = bearer(token()) if has_token else {}

        return await client.put(
            f"/internal/v1/account-erasures/{event_id}",
            json=payload,
            headers=headers,
        )

    return _put


async def test_service_token_returns_401(
    put_erasure: PutErasure,
):
    r = await put_erasure(token=service_token)
    assert r.status_code == status.HTTP_401_UNAUTHORIZED


async def test_erasure_token_signed_with_service_pk_returns_401(
    put_erasure: PutErasure,
):
    r = await put_erasure(token=lambda: sign(_ERASURE_TEMPLATE, SERVICE_PRIVATE_KEY))
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.json()["detail"] == "invalid_token"


async def test_erasure_token_with_service_typ_returns_401(put_erasure: PutErasure):
    service_typ = load_token("service").header.typ
    copy = _ERASURE_TEMPLATE.model_copy(
        update={
            "header": _ERASURE_TEMPLATE.header.model_copy(update={"typ": service_typ})
        }
    )
    r = await put_erasure(token=lambda: sign(copy, ERASURE_PRIVATE_KEY))
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.json()["detail"] == "invalid_token"


async def test_service_token_signed_with_erasure_pk_returns_401_on_open(
    client: AsyncClient,
):
    r = await client.post(
        "/motions/open",
        json={},
        headers=bearer(service_token(ERASURE_PRIVATE_KEY)),
    )
    assert r.status_code == status.HTTP_401_UNAUTHORIZED


async def test_erasure_token_with_iat_returns_204(
    put_erasure: PutErasure,
):
    r = await put_erasure(
        token=lambda: sign(_ERASURE_TEMPLATE, ERASURE_PRIVATE_KEY, iat=True)
    )
    assert r.status_code == status.HTTP_204_NO_CONTENT


async def test_user_token_returns_401(put_erasure: PutErasure):
    r = await put_erasure(token=lambda: user_token(uuid.uuid4()))
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == CHALLENGE_INVALID_TOKEN


async def test_erasure_token_returns_204(put_erasure: PutErasure):
    r = await put_erasure()
    assert r.status_code == status.HTTP_204_NO_CONTENT


async def test_record_erasure_auth_checked_first(put_erasure: PutErasure):
    r = await put_erasure(has_payload=False, has_token=False)
    assert r.status_code == status.HTTP_401_UNAUTHORIZED
    assert r.headers["WWW-Authenticate"] == 'Bearer realm="voting-engine"'


@pytest.mark.usefixtures("chain")
async def test_erasure_token_is_not_valid_for_motion_open_and_seal(client: AsyncClient):
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )

    r1 = await client.post(
        "/motions/open", json=payload, headers=bearer(erasure_token())
    )

    assert r1.status_code == status.HTTP_401_UNAUTHORIZED
    assert (
        r1.headers["WWW-Authenticate"]
        == 'Bearer realm="voting-engine", error="invalid_token", '
        + 'error_description="The access token is invalid"'
    )

    r2 = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r2.status_code == status.HTTP_200_OK

    r3 = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(erasure_token())
    )
    assert r3.status_code == status.HTTP_401_UNAUTHORIZED
    assert (
        r3.headers["WWW-Authenticate"]
        == 'Bearer realm="voting-engine", error="invalid_token", '
        + 'error_description="The access token is invalid"'
    )


async def test_reject_uppercase_subject_id(put_erasure: PutErasure):
    r = await put_erasure(subject_id=str(uuid.uuid4()).upper())
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_reject_uppercase_event_id(put_erasure: PutErasure):
    r = await put_erasure(event_id=str(uuid.uuid4()).upper())
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_reject_malformatted_erased_at(put_erasure: PutErasure):
    r = await put_erasure(erased_at="2026-08-11T10:00:00Z")
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_reject_invalid_erased_at(put_erasure: PutErasure):
    r = await put_erasure(erased_at="2026-13-45T99:99:99.999Z")
    assert r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


async def test_identical_replay_returns_204(put_erasure: PutErasure):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()

    r1 = await put_erasure(subject_id=subject_id, event_id=event_id)
    assert r1.status_code == status.HTTP_204_NO_CONTENT

    r2 = await put_erasure(subject_id=subject_id, event_id=event_id)
    assert r2.status_code == status.HTTP_204_NO_CONTENT


async def test_same_event_id_different_erased_at_returns_409(
    put_erasure: PutErasure, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()

    r1 = await put_erasure(
        subject_id=subject_id,
        event_id=event_id,
        erased_at="2026-08-11T10:00:00.000Z",
    )
    assert r1.status_code == status.HTTP_204_NO_CONTENT

    r2 = await put_erasure(
        subject_id=subject_id,
        event_id=event_id,
        erased_at="2026-08-11T10:00:00.001Z",
    )
    assert r2.status_code == status.HTTP_409_CONFLICT
    assert r2.json()["detail"] == "event_id_conflict"

    async with sessionmaker_factory() as s:
        read_erased = await s.scalar(
            select(ErasedSubject).where(ErasedSubject.event_id == event_id)
        )
        assert read_erased is not None
        assert read_erased.erased_at == "2026-08-11T10:00:00.000Z"


async def test_same_event_id_different_subject_id_returns_409(
    put_erasure: PutErasure, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()
    new_subject_id = uuid.uuid4()

    r1 = await put_erasure(
        subject_id=subject_id,
        event_id=event_id,
    )
    assert r1.status_code == status.HTTP_204_NO_CONTENT

    r2 = await put_erasure(
        subject_id=new_subject_id,
        event_id=event_id,
    )
    assert r2.status_code == status.HTTP_409_CONFLICT
    assert r2.json()["detail"] == "event_id_conflict"

    async with sessionmaker_factory() as s:
        read_erased = await s.scalar(
            select(ErasedSubject).where(ErasedSubject.event_id == event_id)
        )
        assert read_erased is not None
        assert read_erased.subject_id == subject_id

        assert (
            await s.scalar(
                select(ErasedSubject).where(ErasedSubject.subject_id == new_subject_id)
            )
            is None
        )


async def test_new_event_id_for_tombstoned_subject_returns_409(
    put_erasure: PutErasure, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    event_id = uuid.uuid4()
    new_event_id = uuid.uuid4()
    subject_id = uuid.uuid4()

    r1 = await put_erasure(subject_id=subject_id, event_id=event_id)
    assert r1.status_code == status.HTTP_204_NO_CONTENT

    r2 = await put_erasure(subject_id=subject_id, event_id=new_event_id)
    assert r2.status_code == status.HTTP_409_CONFLICT
    assert r2.json()["detail"] == "subject_already_erased"

    async with sessionmaker_factory() as s:
        read_erased = await s.scalar(
            select(ErasedSubject).where(ErasedSubject.subject_id == subject_id)
        )
        assert read_erased is not None
        assert read_erased.event_id == event_id


@pytest.mark.usefixtures("chain")
async def test_erasure_touches_only_roster_user_id(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    put_erasure: PutErasure,
):
    motion_1 = uuid.uuid4()
    motion_2 = uuid.uuid4()
    user_1 = uuid.uuid4()
    user_2 = uuid.uuid4()
    unit_1 = uuid.uuid4()
    unit_2 = uuid.uuid4()

    # open and seal the first motion, user_1 casts
    payload_1 = open_motion_payload(
        motion_1, users=(user_1, user_2), units=(unit_1, unit_2)
    )

    open_motion_1 = await client.post(
        "/motions/open", json=payload_1, headers=bearer(service_token())
    )
    assert open_motion_1.status_code == status.HTTP_200_OK

    cast = await client.post(
        f"/motions/{motion_1}/ballots",
        json={"choice": "yes", "unit_id": str(unit_1)},
        headers=bearer(user_token(user_1)),
    )
    assert cast.status_code == status.HTTP_201_CREATED

    seal_motion_1 = await client.post(
        f"/motions/{motion_1}/seal", headers=bearer(service_token())
    )
    assert seal_motion_1.status_code == status.HTTP_200_OK

    # open the second_motion
    payload_2 = open_motion_payload(
        motion_2, users=(user_1, user_2), units=(unit_1, unit_2)
    )

    open_motion_2 = await client.post(
        "/motions/open", json=payload_2, headers=bearer(service_token())
    )
    assert open_motion_2.status_code == status.HTTP_200_OK

    roster_1_before_erasure = await client.get(
        f"/motions/{motion_1}/roster", headers=bearer(service_token())
    )
    assert roster_1_before_erasure.status_code == status.HTTP_200_OK

    roster_2_before_erasure = await client.get(
        f"/motions/{motion_2}/roster", headers=bearer(service_token())
    )
    assert roster_2_before_erasure.status_code == status.HTTP_200_OK

    motion_1_tally_before = await client.get(
        f"/motions/{motion_1}/tally", headers=bearer(service_token())
    )
    assert motion_1_tally_before.status_code == status.HTTP_200_OK

    motion_1_user_1_receipt_before = await client.get(
        f"/motions/{motion_1}/receipt/{payload_1['roster'][0]['unit_id']}",
        headers=bearer(service_token()),
    )
    assert motion_1_user_1_receipt_before.status_code == status.HTTP_200_OK

    erase_user_1 = await put_erasure(subject_id=user_1)
    assert erase_user_1.status_code == status.HTTP_204_NO_CONTENT

    roster_1_after_erasure = await client.get(
        f"/motions/{motion_1}/roster", headers=bearer(service_token())
    )

    roster_2_after_erasure = await client.get(
        f"/motions/{motion_2}/roster", headers=bearer(service_token())
    )

    motion_1_tally_after = await client.get(
        f"/motions/{motion_1}/tally", headers=bearer(service_token())
    )

    motion_1_user_1_receipt_after = await client.get(
        f"/motions/{motion_1}/receipt/{payload_1['roster'][0]['unit_id']}",
        headers=bearer(service_token()),
    )

    assert motion_1_user_1_receipt_after.json() == motion_1_user_1_receipt_before.json()
    assert motion_1_tally_after.json() == motion_1_tally_before.json()
    assert roster_1_after_erasure.json() == roster_1_before_erasure.json()
    assert roster_2_after_erasure.json() == roster_2_before_erasure.json()

    async with sessionmaker_factory() as s:
        erased_user_motion_1_rows = (
            await s.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_1,
                    RosterEntry.unit_id == uuid.UUID(payload_1["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(erased_user_motion_1_rows) == 1
        assert erased_user_motion_1_rows[0].user_id is None
        assert erased_user_motion_1_rows[0].weight == Decimal(
            payload_1["roster"][0]["weight"]
        ).quantize(DECIMAL_QUANT)

        erased_user_motion_2_rows = (
            await s.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_2,
                    RosterEntry.unit_id == uuid.UUID(payload_2["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(erased_user_motion_2_rows) == 1
        assert erased_user_motion_2_rows[0].user_id is None
        assert erased_user_motion_2_rows[0].weight == Decimal(
            payload_2["roster"][0]["weight"]
        ).quantize(DECIMAL_QUANT)

        kept_user_motion_1_rows = (
            await s.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_1,
                    RosterEntry.unit_id == uuid.UUID(payload_1["roster"][1]["unit_id"]),
                )
            )
        ).all()

        assert len(kept_user_motion_1_rows) == 1
        assert kept_user_motion_1_rows[0].user_id == user_2
        assert kept_user_motion_1_rows[0].weight == Decimal(
            payload_1["roster"][1]["weight"]
        ).quantize(DECIMAL_QUANT)

        kept_user_motion_2_rows = (
            await s.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_2,
                    RosterEntry.unit_id == uuid.UUID(payload_2["roster"][1]["unit_id"]),
                )
            )
        ).all()

        assert len(kept_user_motion_2_rows) == 1
        assert kept_user_motion_2_rows[0].user_id == user_2
        assert kept_user_motion_2_rows[0].weight == Decimal(
            payload_2["roster"][1]["weight"]
        ).quantize(DECIMAL_QUANT)


async def test_erased_stores_the_validated_payload(
    put_erasure: PutErasure, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    event_id = uuid.uuid4()
    subject_id = uuid.uuid4()
    erased_at = "2026-08-11T10:00:00.000Z"

    r = await put_erasure(subject_id=subject_id, event_id=event_id, erased_at=erased_at)
    assert r.status_code == status.HTTP_204_NO_CONTENT

    async with sessionmaker_factory() as s:
        read_erased = await s.scalar(
            select(ErasedSubject).where(ErasedSubject.event_id == event_id)
        )
        assert read_erased is not None
        assert read_erased.schema_version == 1
        assert read_erased.type == "core.account-erased.v1"
        assert read_erased.erased_at == "2026-08-11T10:00:00.000Z"
        assert read_erased.subject_id == subject_id


class RacingErasure(Protocol):
    async def __call__(
        self,
        *,
        subject_id: uuid.UUID,
        event_id: uuid.UUID,
        other_event_id: uuid.UUID | None = ...,
    ) -> Response: ...


@pytest_asyncio.fixture
async def racing_erasure(
    sessionmaker_factory: async_sessionmaker[AsyncSession], put_erasure: PutErasure
) -> RacingErasure:
    async def _race(
        *,
        subject_id: uuid.UUID,
        event_id: uuid.UUID,
        other_event_id: uuid.UUID | None = None,
    ):
        async with sessionmaker_factory() as competitor:
            competitor.add(
                ErasedSubject(
                    subject_id=subject_id,
                    event_id=event_id,
                    type="core.account-erased.v1",
                    schema_version=1,
                    erased_at="2026-08-11T10:00:00.000Z",
                )
            )
            await competitor.flush()
            task = asyncio.create_task(
                put_erasure(
                    subject_id=subject_id,
                    event_id=other_event_id if other_event_id is not None else event_id,
                    type="core.account-erased.v1",
                    schema_version=1,
                    erased_at="2026-08-11T10:00:00.000Z",
                )
            )
            await asyncio.sleep(0.2)
            await competitor.commit()
            return await task

    return _race


async def test_racing_erasures_with_different_event_ids_return_409(
    racing_erasure: RacingErasure, caplog: pytest.LogCaptureFixture
):
    subject_id = uuid.uuid4()
    event_id = uuid.uuid4()
    other_event_id = uuid.uuid4()

    r = await racing_erasure(
        subject_id=subject_id, event_id=event_id, other_event_id=other_event_id
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "subject_already_erased"
    assert (
        f"concurrent erasure insert for event {other_event_id}, retrying" in caplog.text
    )
    assert f"{subject_id}" not in caplog.text


async def test_racing_erasures_for_the_same_request_do_not_error(
    racing_erasure: RacingErasure, caplog: pytest.LogCaptureFixture
):
    subject_id = uuid.uuid4()
    event_id = uuid.uuid4()

    r = await racing_erasure(subject_id=subject_id, event_id=event_id)
    assert r.status_code == status.HTTP_204_NO_CONTENT
    assert f"concurrent erasure insert for event {event_id}, retrying" in caplog.text
    assert f"{subject_id}" not in caplog.text


class BlockByErasure(Protocol):
    async def __call__(
        self,
        *,
        motion_id: uuid.UUID,
        user_id: uuid.UUID,
        unit_id: uuid.UUID,
        request: Callable[[], Coroutine[object, object, Response]],
        cast: bool = ...,
    ) -> tuple[Response, uuid.UUID]: ...


@pytest_asyncio.fixture
async def blocked_by_erasure(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    sessionmaker_factory: async_sessionmaker[AsyncSession],
) -> BlockByErasure:
    # chain is required: _block opens a motion, which anchors
    _ = chain

    async def _block(
        *,
        motion_id: uuid.UUID,
        user_id: uuid.UUID,
        unit_id: uuid.UUID,
        request: Callable[[], Coroutine[object, object, Response]],
        cast: bool = False,
    ):
        payload = open_motion_payload(
            motion_id, users=(user_id, uuid.uuid4()), units=(unit_id, uuid.uuid4())
        )

        open_motion = await client.post(
            "/motions/open", json=payload, headers=bearer(service_token())
        )
        assert open_motion.status_code == status.HTTP_200_OK

        if cast:
            assert (
                await client.post(
                    f"/motions/{motion_id}/ballots",
                    json={"choice": "yes", "unit_id": str(unit_id)},
                    headers=bearer(user_token(user_id)),
                )
            ).status_code == status.HTTP_201_CREATED

        async with sessionmaker_factory() as competitor:
            _ = await competitor.execute(
                update(RosterEntry)
                .where(RosterEntry.user_id == user_id)
                .values(user_id=None)
            )
            task = asyncio.create_task(request())
            await asyncio.sleep(0.2)
            await competitor.commit()
            return await task, uuid.UUID(payload["roster"][0]["unit_id"])

    return _block


async def test_cast_blocked_by_erasure_answers_403(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    blocked_by_erasure: BlockByErasure,
):
    motion_id = uuid.uuid4()
    user_id = uuid.uuid4()
    unit_id = uuid.uuid4()

    r, unit_id = await blocked_by_erasure(
        motion_id=motion_id,
        user_id=user_id,
        unit_id=unit_id,
        request=lambda: client.post(
            f"/motions/{motion_id}/ballots",
            json={"choice": "yes", "unit_id": str(unit_id)},
            headers=bearer(user_token(user_id)),
        ),
    )
    assert r.status_code == status.HTTP_403_FORBIDDEN
    assert r.json()["detail"] == "voter is not authorized"

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(BallotEvent.unit_id == unit_id)
            )
        ).all()
        assert ballots == []


async def test_withdraw_blocked_by_erasure_answers_403(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    blocked_by_erasure: BlockByErasure,
):
    motion_id = uuid.uuid4()
    user_id = uuid.uuid4()
    unit_id = uuid.uuid4()

    r, unit_id = await blocked_by_erasure(
        motion_id=motion_id,
        user_id=user_id,
        unit_id=unit_id,
        request=lambda: client.delete(
            f"/motions/{motion_id}/ballots/{unit_id}",
            headers=bearer(user_token(user_id)),
        ),
        cast=True,
    )
    assert r.status_code == status.HTTP_403_FORBIDDEN
    assert r.json()["detail"] == "voter is not authorized"

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(BallotEvent.unit_id == unit_id)
            )
        ).all()
        assert len(ballots) == 1
        assert ballots[0].choice == Choice.yes


@pytest.mark.usefixtures("chain")
async def test_erasure_that_never_commits_times_cast_out_with_503(
    client: AsyncClient, sessionmaker_factory: async_sessionmaker[AsyncSession]
):
    motion_id = uuid.uuid4()
    user_id = uuid.uuid4()
    unit_id = uuid.uuid4()

    payload = open_motion_payload(
        motion_id, users=(user_id, uuid.uuid4()), units=(unit_id, uuid.uuid4())
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as competitor:
        _ = await competitor.execute(
            update(RosterEntry)
            .where(RosterEntry.user_id == user_id)
            .values(user_id=None)
        )
        task = asyncio.create_task(
            client.post(
                f"/motions/{motion_id}/ballots",
                json={"choice": "yes", "unit_id": str(unit_id)},
                headers=bearer(user_token(user_id)),
            )
        )

        r = await asyncio.wait_for(task, 5)
        assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert r.json()["detail"] == "lock is not available"

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(
                    BallotEvent.unit_id == uuid.UUID(payload["roster"][0]["unit_id"])
                )
            )
        ).all()
        assert ballots == []


@pytest.mark.usefixtures("chain")
async def test_open_stores_null_for_tombstoned_subject(
    client: AsyncClient,
    put_erasure: PutErasure,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    caplog: pytest.LogCaptureFixture,
):
    user_id_1 = uuid.uuid4()
    unit_id_1 = uuid.uuid4()
    erase_user_1 = await put_erasure(subject_id=user_id_1)
    assert erase_user_1.status_code == status.HTTP_204_NO_CONTENT

    user_id_2 = uuid.uuid4()
    unit_id_2 = uuid.uuid4()
    motion_id = uuid.uuid4()

    payload = open_motion_payload(
        motion_id=motion_id, users=(user_id_1, user_id_2), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as checker:
        tombstoned_row = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(tombstoned_row) == 1
        assert tombstoned_row[0].user_id is None
        assert tombstoned_row[0].weight == Decimal(
            payload["roster"][0]["weight"]
        ).quantize(DECIMAL_QUANT)

        active_row = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][1]["unit_id"]),
                )
            )
        ).all()
        assert len(active_row) == 1
        assert active_row[0].user_id == user_id_2
        assert active_row[0].weight == Decimal(payload["roster"][1]["weight"]).quantize(
            DECIMAL_QUANT
        )

    assert (
        f"open command for motion {motion_id} named 1 tombstoned subjects"
        in caplog.text
    )
    assert f"{user_id_1}" not in caplog.text


@pytest.mark.usefixtures("chain")
async def test_open_replay_with_tombstoned_user_returns_200(
    client: AsyncClient, put_erasure: PutErasure
):
    user_id_1 = uuid.uuid4()
    user_id_2 = uuid.uuid4()
    unit_id_1 = uuid.uuid4()
    unit_id_2 = uuid.uuid4()
    motion_id = uuid.uuid4()

    payload = open_motion_payload(
        motion_id=motion_id, users=(user_id_1, user_id_2), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    erase_user_1 = await put_erasure(subject_id=user_id_1)
    assert erase_user_1.status_code == status.HTTP_204_NO_CONTENT

    open_motion_replay = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion_replay.status_code == status.HTTP_200_OK

    assert open_motion.json() == open_motion_replay.json()


@pytest.mark.usefixtures("chain")
async def test_open_replay_with_modified_tombstoned_user_weight_returns_409(
    client: AsyncClient, put_erasure: PutErasure
):
    user_id_1 = uuid.uuid4()
    user_id_2 = uuid.uuid4()
    unit_id_1 = uuid.uuid4()
    unit_id_2 = uuid.uuid4()
    motion_id = uuid.uuid4()

    payload = open_motion_payload(
        motion_id=motion_id, users=(user_id_1, user_id_2), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    erase_user_1 = await put_erasure(subject_id=user_id_1)
    assert erase_user_1.status_code == status.HTTP_204_NO_CONTENT

    payload["roster"][0]["weight"] = "5.0000"

    open_motion_replay = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion_replay.status_code == status.HTTP_409_CONFLICT

    assert open_motion_replay.json()["detail"] == "motion exists with different roster"


@pytest.mark.usefixtures("chain")
async def test_erasure_of_already_frozen_motion_does_not_change_quorum_denominator(
    client: AsyncClient,
    put_erasure: PutErasure,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    user_id_1 = uuid.uuid4()
    user_id_2 = uuid.uuid4()
    unit_id_1 = uuid.uuid4()
    unit_id_2 = uuid.uuid4()
    motion_id = uuid.uuid4()

    payload = open_motion_payload(
        motion_id=motion_id,
        users=(user_id_1, user_id_2),
        units=(unit_id_1, unit_id_2),
        quorum_threshold=Decimal("0.75"),
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    erase_user_1 = await put_erasure(subject_id=user_id_1)
    assert erase_user_1.status_code == status.HTTP_204_NO_CONTENT

    user_2_cast = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(unit_id_2)},
        headers=bearer(user_token(user_id_2)),
    )
    assert user_2_cast.status_code == status.HTTP_201_CREATED

    seal_motion = await client.post(
        f"/motions/{motion_id}/seal", headers=bearer(service_token())
    )
    assert seal_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as checker:
        decisions = (
            await checker.scalars(
                select(Decision).where(Decision.motion_id == motion_id)
            )
        ).all()
        assert len(decisions) == 1
        assert not decisions[0].quorum_met


@pytest.mark.usefixtures("chain")
async def test_erasure_waits_for_in_flight_cast_and_returns_204(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    put_erasure: PutErasure,
):
    motion_id = uuid.uuid4()
    user_id = uuid.uuid4()
    unit_id = uuid.uuid4()

    payload = open_motion_payload(
        motion_id=motion_id,
        users=(user_id, uuid.uuid4()),
        units=(unit_id, uuid.uuid4()),
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as competitor:
        _ = await competitor.execute(
            select(Motion).where(Motion.id == motion_id).with_for_update(read=True)
        )
        cast = asyncio.create_task(
            client.post(
                f"/motions/{motion_id}/ballots",
                json={"choice": "yes", "unit_id": str(unit_id)},
                headers=bearer(user_token(user_id)),
            )
        )
        await asyncio.sleep(0.2)
        erase = asyncio.create_task(put_erasure(subject_id=user_id))
        await asyncio.sleep(0.2)
        assert not erase.done()
        await competitor.commit()
        cast_response = await cast
        erase_response = await erase
        assert cast_response.status_code == status.HTTP_201_CREATED
        assert erase_response.status_code == status.HTTP_204_NO_CONTENT

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(BallotEvent.motion_id == motion_id)
            )
        ).all()
        assert len(ballots) == 1

        roster = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(roster) == 1
        assert roster[0].user_id is None


async def test_reject_additional_fields(put_erasure: PutErasure):
    erase = await put_erasure(extra={"actor": "core"})
    assert erase.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT

    erase_2 = await put_erasure(
        extra={"subject_id": "aff03b1d-4124-42dc-9a51-73a2102b3820"}
    )
    assert erase_2.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT


@pytest.mark.usefixtures("chain")
async def test_cast_from_tombstoned_subject_returns_403(
    client: AsyncClient,
    make_tombstone: MakeTombstone,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    erased, kept, motion = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    unit_id_1, unit_id_2 = uuid.uuid4(), uuid.uuid4()
    payload = open_motion_payload(
        motion_id=motion, users=(erased, kept), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    await make_tombstone(event_id=uuid.uuid4(), subject_id=erased)

    cast_erased = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(unit_id_1)},
        headers=bearer(user_token(erased)),
    )
    assert cast_erased.status_code == status.HTTP_403_FORBIDDEN
    assert cast_erased.json()["detail"] == "voter is not authorized"

    cast_kept = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(unit_id_2)},
        headers=bearer(user_token(kept)),
    )
    assert cast_kept.status_code == status.HTTP_201_CREATED

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(BallotEvent.motion_id == motion)
            )
        ).all()

        assert len(ballots) == 1
        assert ballots[0].unit_id == uuid.UUID(payload["roster"][1]["unit_id"])

        roster = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"])
                )
            )
        ).all()
        assert len(roster) == 1
        assert roster[0].user_id == erased


@pytest.mark.usefixtures("chain")
async def test_withdraw_from_tombstoned_subject_returns_403(
    client: AsyncClient,
    make_tombstone: MakeTombstone,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    erased, kept, motion = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    unit_id_1, unit_id_2 = uuid.uuid4(), uuid.uuid4()
    payload = open_motion_payload(
        motion_id=motion, users=(erased, kept), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    cast_erased = await client.post(
        f"/motions/{motion}/ballots",
        json={"choice": "yes", "unit_id": str(unit_id_1)},
        headers=bearer(user_token(erased)),
    )
    assert cast_erased.status_code == status.HTTP_201_CREATED

    await make_tombstone(event_id=uuid.uuid4(), subject_id=erased)

    withdraw_erased = await client.delete(
        f"/motions/{motion}/ballots/{unit_id_1}",
        headers=bearer(user_token(erased)),
    )
    assert withdraw_erased.status_code == status.HTTP_403_FORBIDDEN

    async with sessionmaker_factory() as checker:
        ballots = (
            await checker.scalars(
                select(BallotEvent).where(
                    BallotEvent.motion_id == motion,
                    BallotEvent.unit_id == uuid.UUID(payload["roster"][0]["unit_id"]),
                )
            )
        ).all()

        assert len(ballots) == 1
        assert ballots[0].choice == Choice.yes


@pytest.mark.usefixtures("chain")
async def test_erasure_blocked_past_the_bound_returns_503(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    put_erasure: PutErasure,
):
    motion_id = uuid.uuid4()
    user_id = uuid.uuid4()
    unit_id = uuid.uuid4()

    open_motion = await client.post(
        "/motions/open",
        json=open_motion_payload(
            motion_id=motion_id,
            users=(user_id, uuid.uuid4()),
            units=(unit_id, uuid.uuid4()),
        ),
        headers=bearer(service_token()),
    )
    assert open_motion.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as competitor:
        _ = await competitor.execute(
            select(RosterEntry)
            .where(RosterEntry.user_id == user_id)
            .with_for_update(read=True)
        )
        erase = await put_erasure(subject_id=user_id)
        assert erase.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert erase.json()["detail"] == "lock is not available"
        assert f"{user_id}" not in erase.text

        await competitor.rollback()

    async with sessionmaker_factory() as checker:
        assert (
            await checker.scalar(
                select(ErasedSubject).where(ErasedSubject.subject_id == user_id)
            )
        ) is None


@pytest.mark.usefixtures("chain")
async def test_open_replay_after_raced_erasure_returns_200(
    client: AsyncClient,
    make_tombstone: MakeTombstone,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    caplog: pytest.LogCaptureFixture,
):
    erased, kept, motion = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    unit_id_1, unit_id_2 = uuid.uuid4(), uuid.uuid4()
    payload = open_motion_payload(
        motion_id=motion, users=(erased, kept), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    await make_tombstone(event_id=uuid.uuid4(), subject_id=erased)

    open_replay = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_replay.status_code == status.HTTP_200_OK
    assert open_motion.json()["tx_hash"] == open_replay.json()["tx_hash"]

    assert (
        f"motion {motion} carries 1 erased subjects in roster_entry.user_id"
        in caplog.text
    )
    assert f"{erased}" not in caplog.text

    async with sessionmaker_factory() as checker:
        roster = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"])
                )
            )
        ).all()
        assert len(roster) == 1
        assert roster[0].user_id == erased


@pytest.mark.usefixtures("chain")
async def test_erasure_replay_clears_a_raced_roster_row(
    client: AsyncClient,
    make_tombstone: MakeTombstone,
    put_erasure: PutErasure,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    erased, kept = uuid.uuid4(), uuid.uuid4()
    motion_id, event_id = uuid.uuid4(), uuid.uuid4()
    unit_id_1, unit_id_2 = uuid.uuid4(), uuid.uuid4()
    payload = open_motion_payload(
        motion_id=motion_id, users=(erased, kept), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    await make_tombstone(event_id=event_id, subject_id=erased)

    async with sessionmaker_factory() as checker:
        raced_row = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(raced_row) == 1
        assert raced_row[0].user_id == erased

    replay = await put_erasure(subject_id=erased, event_id=event_id)
    assert replay.status_code == status.HTTP_204_NO_CONTENT

    async with sessionmaker_factory() as checker:
        repaired_row = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(repaired_row) == 1
        assert repaired_row[0].user_id is None
        assert repaired_row[0].weight == Decimal(
            payload["roster"][0]["weight"]
        ).quantize(DECIMAL_QUANT)

        active_row = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][1]["unit_id"]),
                )
            )
        ).all()
        assert len(active_row) == 1
        assert active_row[0].user_id == kept


@pytest.mark.usefixtures("chain")
async def test_event_id_conflict_leaves_a_raced_roster_row(
    client: AsyncClient,
    make_tombstone: MakeTombstone,
    put_erasure: PutErasure,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    erased, kept = uuid.uuid4(), uuid.uuid4()
    motion_id, event_id = uuid.uuid4(), uuid.uuid4()
    unit_id_1, unit_id_2 = uuid.uuid4(), uuid.uuid4()
    payload = open_motion_payload(
        motion_id=motion_id, users=(erased, kept), units=(unit_id_1, unit_id_2)
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK

    await make_tombstone(event_id=event_id, subject_id=erased)

    conflict = await put_erasure(
        subject_id=erased, event_id=event_id, erased_at="2026-08-11T10:00:01.000Z"
    )
    assert conflict.status_code == status.HTTP_409_CONFLICT
    assert conflict.json()["detail"] == "event_id_conflict"

    async with sessionmaker_factory() as checker:
        raced_row = (
            await checker.scalars(
                select(RosterEntry).where(
                    RosterEntry.motion_id == motion_id,
                    RosterEntry.unit_id == uuid.UUID(payload["roster"][0]["unit_id"]),
                )
            )
        ).all()
        assert len(raced_row) == 1
        assert raced_row[0].user_id == erased


@pytest.mark.usefixtures("chain")
async def test_open_422s_on_duplicate_pair_for_erased_subject(
    client: AsyncClient,
    put_erasure: PutErasure,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion_id, user, unit = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    erase = await put_erasure(subject_id=user, event_id=uuid.uuid4())
    assert erase.status_code == status.HTTP_204_NO_CONTENT

    payload = open_motion_payload(
        motion_id, users=(user, uuid.uuid4()), units=(unit, uuid.uuid4())
    )
    payload["roster"].append(
        RosterEntryPayload(user_id=str(user), unit_id=str(unit), weight="2.5")
    )

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
    assert open_motion.json()["detail"] == "duplicate user-unit in roster"

    async with sessionmaker_factory() as checker:
        rows = (
            await checker.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        assert rows == []


@pytest.mark.usefixtures("chain")
async def test_reopen_422s_on_duplicate_pair_for_erased_subject(
    client: AsyncClient,
    put_erasure: PutErasure,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion_id, user, unit = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    payload = open_motion_payload(
        motion_id, users=(user, uuid.uuid4()), units=(unit, uuid.uuid4())
    )
    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == status.HTTP_200_OK
    async with sessionmaker_factory() as s:
        rows = (
            await s.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        before_rows = len(rows)
        before_commit = await s.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert before_commit is not None
        before_commit_root, before_commit_tx = (
            before_commit.merkle_root,
            before_commit.anchored_tx,
        )

    erase = await put_erasure(subject_id=user, event_id=uuid.uuid4())
    assert erase.status_code == status.HTTP_204_NO_CONTENT

    replay = deepcopy(payload)
    replay["roster"].append(
        RosterEntryPayload(user_id=str(user), unit_id=str(unit), weight="2.5")
    )
    replay_motion = await client.post(
        "/motions/open", json=replay, headers=bearer(service_token())
    )
    assert replay_motion.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT
    assert replay_motion.json()["detail"] == "duplicate user-unit in roster"

    async with sessionmaker_factory() as s:
        rows = (
            await s.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        after_rows = len(rows)
        after_commit = await s.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion_id)
        )
        assert before_rows == after_rows
        assert after_commit is not None
        assert before_commit_root == after_commit.merkle_root
        assert before_commit_tx == after_commit.anchored_tx


class ErasedCoowners(NamedTuple):
    payload: MotionPayload
    tx_hash: str
    coowner_b: uuid.UUID
    unit_shared: uuid.UUID


@pytest_asyncio.fixture
async def erased_coowners(
    chain: AsyncWeb3[AsyncHTTPProvider], client: AsyncClient, put_erasure: PutErasure
) -> ErasedCoowners:
    _ = chain
    motion_id = uuid.uuid4()
    unit_shared, unit_other = uuid.uuid4(), uuid.uuid4()
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    payload = open_motion_payload(
        motion_id, users=(a, c), units=(unit_shared, unit_other)
    )
    payload["roster"].append(
        RosterEntryPayload(user_id=str(b), unit_id=str(unit_shared), weight="2.5")
    )

    first = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert first.status_code == status.HTTP_200_OK

    for subject in (a, b):
        erase = await put_erasure(subject_id=subject, event_id=uuid.uuid4())
        assert erase.status_code == status.HTTP_204_NO_CONTENT

    return ErasedCoowners(
        payload=payload,
        tx_hash=first.json()["tx_hash"],
        coowner_b=b,
        unit_shared=unit_shared,
    )


async def test_reopen_dropping_an_erased_coowner_is_409(
    erased_coowners: ErasedCoowners, client: AsyncClient
):
    payload, _tx_hash, coowner_b, _unit_shared = erased_coowners
    replay = deepcopy(payload)
    replay["roster"] = [r for r in replay["roster"] if r["user_id"] != str(coowner_b)]

    r = await client.post("/motions/open", json=replay, headers=bearer(service_token()))
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion exists with different roster"


async def test_reopen_adding_an_erased_coowner_is_409(
    erased_coowners: ErasedCoowners, client: AsyncClient, put_erasure: PutErasure
):
    d = uuid.uuid4()
    erase = await put_erasure(subject_id=d, event_id=uuid.uuid4())
    assert erase.status_code == status.HTTP_204_NO_CONTENT

    payload, _tx_hash, _coowner_b, unit_shared = erased_coowners

    replay = deepcopy(payload)
    replay["roster"].append(
        RosterEntryPayload(user_id=str(d), unit_id=str(unit_shared), weight="2.5")
    )

    r = await client.post("/motions/open", json=replay, headers=bearer(service_token()))
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion exists with different roster"


async def test_faithful_reopen_with_erased_coowners_is_idempotent(
    erased_coowners: ErasedCoowners, client: AsyncClient
):
    payload, tx_hash, _coowner_b, _unit_shared = erased_coowners

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK
    assert r.json()["tx_hash"] == tx_hash


@pytest.mark.usefixtures("chain")
async def test_erasure_after_the_tombstone_read_clears_the_new_rows(
    put_erasure: PutErasure,
    monkeypatch: pytest.MonkeyPatch,
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    subject_1, subject_2, motion = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    erasures: list[asyncio.Task[Response]] = []

    async def read_then_erase(
        user_ids: list[uuid.UUID], session: AsyncSession
    ) -> set[uuid.UUID]:
        found = await tombstoned_subjects(user_ids, session)
        for subject_id in subject_1, subject_2:
            erasures.append(
                asyncio.create_task(
                    put_erasure(
                        subject_id=subject_id,
                        event_id=uuid.uuid4(),
                    )
                )
            )

        async with asyncio.timeout(5):
            # Postgres sets the lock wait, so an asyncio.Event cannot signal it.
            while (  # noqa: ASYNC110
                sum(task.done() for task in erasures)
                + await lock_waits(sessionmaker_factory)
                < 2
            ):
                await asyncio.sleep(0.01)
        return found

    monkeypatch.setattr("app.routers.motion.tombstoned_subjects", read_then_erase)

    payload = open_motion_payload(
        motion,
        users=(subject_1, subject_2),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r_open = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r_open.status_code == status.HTTP_200_OK

    r_erasures = await asyncio.gather(*erasures)
    assert [r.status_code for r in r_erasures] == [
        status.HTTP_204_NO_CONTENT,
        status.HTTP_204_NO_CONTENT,
    ]

    async with sessionmaker_factory() as checker:
        rows = (
            await checker.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion)
            )
        ).all()
        assert [row.user_id for row in rows] == [None, None]


@pytest.mark.usefixtures("chain")
async def test_open_waits_for_an_erasure_in_progress_and_stores_null(
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    client: AsyncClient,
):
    subject_id = uuid.uuid4()
    subject_unit = uuid.uuid4()

    payload = open_motion_payload(
        uuid.uuid4(),
        users=(subject_id, uuid.uuid4()),
        units=(subject_unit, uuid.uuid4()),
    )

    async with sessionmaker_factory() as competitor:
        await lock_tombstones(competitor, exclusive=True)
        competitor.add(
            ErasedSubject(
                subject_id=subject_id,
                erased_at="2026-08-11T10:00:00.000Z",
                event_id=uuid.uuid4(),
                type="core.account-erased.v1",
                schema_version=1,
            )
        )
        await competitor.flush()

        open_task = asyncio.create_task(
            client.post("/motions/open", json=payload, headers=bearer(service_token()))
        )
        async with asyncio.timeout(5):
            # Postgres sets the lock wait, so an asyncio.Event cannot signal it.
            while await lock_waits(sessionmaker_factory) != 1:  # noqa: ASYNC110
                await asyncio.sleep(0.01)

        await competitor.commit()

    r = await open_task
    assert r.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as checker:
        subject_in_roster = (
            await checker.execute(
                select(RosterEntry.user_id).where(RosterEntry.unit_id == subject_unit)
            )
        ).scalar_one()
        assert subject_in_roster is None


@pytest.mark.usefixtures("chain")
async def test_open_does_not_wait_for_another_open(
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    client: AsyncClient,
):
    payload = open_motion_payload(
        uuid.uuid4(),
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )

    async with sessionmaker_factory() as competitor:
        await lock_tombstones(competitor, exclusive=False)
        r = await asyncio.wait_for(
            client.post("/motions/open", json=payload, headers=bearer(service_token())),
            2,
        )
        assert r.status_code == status.HTTP_200_OK


@pytest.mark.usefixtures("chain")
async def test_open_blocked_by_an_erasure_returns_503_and_a_retry_succeeds(
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    client: AsyncClient,
):
    motion = uuid.uuid4()
    payload = open_motion_payload(
        motion,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )

    async with sessionmaker_factory() as competitor:
        await lock_tombstones(competitor, exclusive=True)
        r = await asyncio.wait_for(
            client.post("/motions/open", json=payload, headers=bearer(service_token())),
            5,
        )
        assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert r.json()["detail"] == "lock is not available"

        motion_row = await competitor.scalar(select(Motion).where(Motion.id == motion))
        assert motion_row is None

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as checker:
        motion_row = (
            await checker.execute(select(Motion).where(Motion.id == motion))
        ).scalar_one()


async def test_erasure_blocked_by_an_open_past_the_bound_returns_503(
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    put_erasure: PutErasure,
):
    subject = uuid.uuid4()
    async with sessionmaker_factory() as competitor:
        await lock_tombstones(competitor, exclusive=False)
        r = await asyncio.wait_for(put_erasure(subject_id=subject), 5)
        assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
        assert r.json()["detail"] == "lock is not available"

    async with sessionmaker_factory() as checker:
        tombstone_row = (
            await checker.execute(
                select(ErasedSubject).where(ErasedSubject.subject_id == subject)
            )
        ).scalar_one_or_none()
        assert tombstone_row is None


@pytest.mark.usefixtures("chain")
async def test_open_waits_for_the_tombstone_lock_without_the_motion_row(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion = uuid.uuid4()
    payload = open_motion_payload(
        motion,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as competitor:
        await lock_tombstones(competitor, exclusive=True)
        replay_task = asyncio.create_task(
            client.post("/motions/open", json=payload, headers=bearer(service_token()))
        )

        async with asyncio.timeout(5):
            # Postgres sets the lock wait, so an asyncio.Event cannot signal it.
            while await lock_waits(sessionmaker_factory) != 1:  # noqa: ASYNC110
                await asyncio.sleep(0.01)

        async with sessionmaker_factory() as probe:
            _ = await probe.execute(
                select(Motion).where(Motion.id == motion).with_for_update(nowait=True)
            )

    r2 = await replay_task
    assert r2.status_code == status.HTTP_200_OK
    assert r.json()["tx_hash"] == r2.json()["tx_hash"]


@pytest.mark.usefixtures("chain")
async def test_erasure_during_anchoring_returns_204(
    monkeypatch: pytest.MonkeyPatch,
    put_erasure: PutErasure,
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    subject, subject_unit, motion = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def erase_during_anchoring(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> TxReceipt:
        r = await asyncio.wait_for(
            put_erasure(subject_id=subject, event_id=uuid.uuid4()), 2
        )
        assert r.status_code == status.HTTP_204_NO_CONTENT
        return await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )

    monkeypatch.setattr(real_chain, "commit", erase_during_anchoring)

    payload = open_motion_payload(
        motion,
        users=(subject, uuid.uuid4()),
        units=(subject_unit, uuid.uuid4()),
    )

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as checker:
        roster_row_id = (
            await checker.execute(
                select(RosterEntry.user_id).where(RosterEntry.unit_id == subject_unit)
            )
        ).scalar_one()
        assert roster_row_id is None


@pytest.mark.usefixtures("chain")
async def test_cast_and_erasure_of_a_co_owner_do_not_deadlock(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    put_erasure: PutErasure,
):
    subject, motion = uuid.uuid4(), uuid.uuid4()
    unit_a, unit_b = sorted([uuid.uuid4(), uuid.uuid4()])
    payload = open_motion_payload(
        motion_id=motion,
        users=(subject, subject),
        units=(unit_b, unit_a),
    )

    r = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert r.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as competitor:
        _ = await competitor.execute(
            select(RosterEntry)
            .where(
                RosterEntry.motion_id == motion,
                RosterEntry.user_id == subject,
                RosterEntry.unit_id == unit_a,
            )
            .with_for_update(key_share=True)
        )

        cast_task = asyncio.create_task(
            client.post(
                f"/motions/{motion}/ballots",
                json={"unit_id": str(unit_a), "choice": "yes"},
                headers=bearer(user_token(subject)),
            )
        )

        async with asyncio.timeout(5):
            # Postgres sets the lock wait, so an asyncio.Event cannot signal it.
            while await lock_waits(sessionmaker_factory) != 1:  # noqa: ASYNC110
                await asyncio.sleep(0.01)

        erasure_task = asyncio.create_task(put_erasure(subject_id=subject))

        async with asyncio.timeout(5):
            # Postgres sets the lock wait, so an asyncio.Event cannot signal it.
            while await lock_waits(sessionmaker_factory) != 2:  # noqa: ASYNC110
                await asyncio.sleep(0.01)

    r_cast = await cast_task
    assert r_cast.status_code in {status.HTTP_201_CREATED, status.HTTP_403_FORBIDDEN}

    r_erasure = await erasure_task
    assert r_erasure.status_code == status.HTTP_204_NO_CONTENT
