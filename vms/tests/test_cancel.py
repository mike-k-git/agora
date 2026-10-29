import asyncio
import uuid
from decimal import Decimal
from typing import NoReturn, cast

import httpx
import pytest
from fastapi import status
from httpx import AsyncClient
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract

from app import chain as real_chain
from app.deps import SessionDep, get_contract, get_motion
from app.fixtures import FIXTURE_ROSTER
from app.main import app
from app.models import Motion, MotionStatus, QuorumBasis, RosterCommitment, RosterEntry
from tests.auth_helpers import bearer, service_token, user_token
from tests.conftest import LogRanges, MakeMotion, commit_stub
from tests.payloads import (
    DEFAULT_QUORUM_THRESHOLD,
    DEFAULT_THRESHOLD,
    MotionPayload,
    MotionStateResponseBody,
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


async def _open(
    *,
    client: AsyncClient,
    motion_id: uuid.UUID,
    quorum_basis: QuorumBasis = QuorumBasis.headcount,
    quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
    threshold: Decimal = DEFAULT_THRESHOLD,
    roster: list[RosterEntryPayload] = ROSTER,
) -> httpx.Response:
    payload: MotionPayload = {
        "id": str(motion_id),
        "quorum_basis": quorum_basis,
        "quorum_threshold": str(quorum_threshold),
        "threshold": str(threshold),
        "roster": roster,
    }
    return await client.post(
        "/motions/open",
        json=payload,
        headers=bearer(service_token()),
    )


async def test_cancel_rejects_a_user_token(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id)

    cancel_res = await client.post(
        f"/motions/{motion_id}/cancel", headers=bearer(user_token(COOWNER_A))
    )
    assert cancel_res.status_code == status.HTTP_401_UNAUTHORIZED
    assert cancel_res.json()["detail"] == "invalid_token"


async def test_cancel_without_a_token_is_401(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id)

    cancel_res = await client.post(
        "/motions/29cc3c3c-940d-4efe-88e3-c5630a1265b1/cancel",
    )
    assert cancel_res.status_code == status.HTTP_401_UNAUTHORIZED
    assert cancel_res.json()["detail"] == "Unauthorized"


@pytest.mark.usefixtures("chain")
async def test_cancel_from_open(client: AsyncClient):
    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_200_OK

    cancel_res = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


async def test_cancel_unknown_motion(client: AsyncClient, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id)

    cancel_res = await client.post(
        "/motions/27b0e81a-6d4f-486f-ae23-8626703fe40c/cancel",
        headers=bearer(service_token()),
    )
    assert cancel_res.status_code == status.HTTP_404_NOT_FOUND
    assert cancel_res.json()["detail"] == "unknown motion"


async def test_cancel_rejected_from_sealing(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.sealing)

    cancel_res = await client.post(
        f"/motions/{motion_id}/cancel",
        headers=bearer(service_token()),
    )
    assert cancel_res.status_code == status.HTTP_409_CONFLICT
    assert cancel_res.json()["detail"] == "motion is sealing or sealed"


async def test_cancel_rejected_from_sealed(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.sealed)

    cancel_res = await client.post(
        f"/motions/{motion_id}/cancel",
        headers=bearer(service_token()),
    )
    assert cancel_res.status_code == status.HTTP_409_CONFLICT
    assert cancel_res.json()["detail"] == "motion is sealing or sealed"


@pytest.mark.usefixtures("chain")
async def test_cancel_is_idempotent(client: AsyncClient):
    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_200_OK

    cancel_res = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data_after_first_cancel = cast(MotionStateResponseBody, state_res.json())
    assert data_after_first_cancel["motion_status"] == MotionStatus.cancelled

    cancel_res_2 = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res_2.status_code == status.HTTP_204_NO_CONTENT

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data_after_second_cancel = cast(MotionStateResponseBody, state_res.json())
    assert data_after_second_cancel == data_after_first_cancel


@pytest.mark.usefixtures("chain")
async def test_cancel_from_anchoring(client: AsyncClient, make_motion: MakeMotion):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.anchoring)

    cancel_res = await client.post(
        f"/motions/{motion_id}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    state_res = await client.get(
        f"/motions/{motion_id}", headers=bearer(service_token())
    )
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


class _SpyContract:
    def __init__(self) -> None:
        self.touched: bool = False

    @property
    def functions(self) -> NoReturn:
        self.touched = True
        raise AssertionError("chain touched on a cancel motion")


async def test_cancel_does_not_read_the_chain(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.open)

    spy = _SpyContract()
    app.dependency_overrides[get_contract] = lambda: spy

    cancel_res = await client.post(
        f"/motions/{motion_id}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT
    assert spy.touched is False


async def test_cast_rejected_on_a_cancelled_motion(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    r = await client.post(
        f"/motions/{motion_id}/ballots",
        json={"choice": "yes", "unit_id": str(FIXTURE_ROSTER[0].unit_id)},
        headers=bearer(user_token(FIXTURE_ROSTER[0].user_id)),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion is not open"


async def test_withdraw_rejected_on_a_cancelled_motion(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    r = await client.delete(
        f"/motions/{motion_id}/ballots/{FIXTURE_ROSTER[0].unit_id}",
        headers=bearer(user_token(FIXTURE_ROSTER[0].user_id)),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion is not open"


@pytest.mark.usefixtures("chain")
async def test_seal_rejected_on_a_cancelled_motion(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    r = await client.post(
        f"/motions/{motion_id}/seal",
        headers=bearer(service_token()),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion is not open"


async def test_tally_rejected_on_a_cancelled_motion(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    r = await client.get(
        f"/motions/{motion_id}/tally",
        headers=bearer(service_token()),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion is not sealed"


async def test_receipt_rejected_on_a_cancelled_motion(
    client: AsyncClient, make_motion: MakeMotion
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    r = await client.get(
        f"/motions/{motion_id}/receipt/{FIXTURE_ROSTER[0].unit_id}",
        headers=bearer(service_token()),
    )
    assert r.status_code == status.HTTP_409_CONFLICT
    assert r.json()["detail"] == "motion is not sealed"


@pytest.mark.usefixtures("chain")
async def test_reopen_a_cancelled_motion_is_409(client: AsyncClient):
    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_200_OK

    cancel_res = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    open2_res = await _open(client=client, motion_id=motion)
    assert open2_res.status_code == status.HTTP_409_CONFLICT
    assert open2_res.json()["detail"] == "motion is cancelled"

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled

    open3_res = await _open(
        client=client, motion_id=motion, threshold=Decimal("0.9000")
    )
    assert open3_res.status_code == status.HTTP_409_CONFLICT
    assert open3_res.json()["detail"] == "motion is cancelled"


@pytest.mark.usefixtures("chain")
async def test_reopen_a_motion_cancelled_before_the_anchor_is_409(
    client: AsyncClient,
    make_motion: MakeMotion,
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    open_res = await _open(
        client=client,
        motion_id=motion_id,
        roster=[
            RosterEntryPayload(
                user_id=str(e.user_id), unit_id=str(e.unit_id), weight=str(e.weight)
            )
            for e in FIXTURE_ROSTER
        ],
    )
    assert open_res.status_code == status.HTTP_409_CONFLICT
    assert open_res.json()["detail"] == "motion is cancelled"


@pytest.mark.usefixtures("chain")
async def test_reopen_a_cancelled_motion_without_rows_writes_none(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    make_motion: MakeMotion,
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled, roster=[])

    open_res = await _open(
        client=client,
        motion_id=motion_id,
        roster=[
            RosterEntryPayload(
                user_id=str(e.user_id), unit_id=str(e.unit_id), weight=str(e.weight)
            )
            for e in FIXTURE_ROSTER
        ],
    )
    assert open_res.status_code == status.HTTP_409_CONFLICT
    assert open_res.json()["detail"] == "motion is cancelled"

    async with sessionmaker_factory() as checker:
        entries = (
            await checker.scalars(
                select(RosterEntry).where(RosterEntry.motion_id == motion_id)
            )
        ).all()
        assert entries == []


@pytest.mark.usefixtures("chain")
async def test_roster_served_on_a_cancelled_motion(client: AsyncClient):
    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_200_OK

    cancel_res = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    roster = await client.get(
        f"/motions/{motion}/roster", headers=bearer(service_token())
    )
    assert roster.status_code == status.HTTP_200_OK


@pytest.mark.usefixtures("chain")
async def test_roster_is_409_when_cancelled_before_the_anchor(
    client: AsyncClient,
    make_motion: MakeMotion,
):
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    roster = await client.get(
        f"/motions/{motion_id}/roster", headers=bearer(service_token())
    )
    assert roster.status_code == status.HTTP_409_CONFLICT
    assert roster.json()["detail"] == "motion was not opened"


@pytest.mark.usefixtures("chain")
async def test_cancel_during_anchoring_survives_the_anchor(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):

    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def anchor_and_cancel(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ):
        receipt = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            private_key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        async with sessionmaker_factory() as editor:
            _ = await editor.execute(
                update(Motion)
                .where(Motion.id == motion_id)
                .values(motion_status=MotionStatus.cancelled)
            )
            await editor.commit()

        return receipt

    monkeypatch.setattr(real_chain, "commit", anchor_and_cancel)

    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_409_CONFLICT
    assert open_res.json()["detail"] == "motion was cancelled during anchoring"

    roster = await client.get(
        f"/motions/{motion}/roster", headers=bearer(service_token())
    )
    assert roster.status_code == status.HTTP_200_OK

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


@pytest.mark.usefixtures("chain")
async def test_cancel_during_sealing_transition(client: AsyncClient):
    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_200_OK

    entered, proceed = asyncio.Event(), asyncio.Event()
    calls: list[int] = []

    async def paused_get_motion(motion_id: uuid.UUID, session: SessionDep) -> Motion:
        motion = await get_motion(motion_id, session)
        first = not calls
        calls.append(1)
        if first:
            entered.set()
            _ = await proceed.wait()
        return motion

    app.dependency_overrides[get_motion] = paused_get_motion

    cancel_task = asyncio.create_task(
        client.post(f"/motions/{motion}/cancel", headers=bearer(service_token()))
    )

    _ = await asyncio.wait_for(entered.wait(), timeout=1)

    try:
        async with asyncio.timeout(10):
            seal_res = await client.post(
                f"/motions/{motion}/seal", headers=bearer(service_token())
            )
        assert seal_res.status_code == status.HTTP_200_OK
    finally:
        proceed.set()

    cancel_res = await cancel_task
    assert cancel_res.status_code == status.HTTP_409_CONFLICT
    assert cancel_res.json()["detail"] == "motion is sealing or sealed"

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.sealed

    tally_res = await client.get(
        f"/motions/{motion}/tally", headers=bearer(service_token())
    )
    assert tally_res.status_code == status.HTTP_200_OK


@pytest.mark.usefixtures("chain")
async def test_cancelled_retry_adopts_an_on_chain_roster_anchor(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
    log_ranges: LogRanges,
):
    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_200_OK

    async with sessionmaker_factory() as editor:
        _ = await editor.execute(
            delete(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        _ = await editor.execute(
            update(Motion)
            .where(Motion.id == motion)
            .values(motion_status=MotionStatus.anchoring)
        )
        await editor.commit()

    cancel_res = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    calls: list[int] = []

    async def fake_broadcast(*args: object, **kwargs: object) -> None:
        _ = args
        _ = kwargs
        calls.append(1)
        return

    monkeypatch.setattr(real_chain, "commit", fake_broadcast)

    open_res_2 = await _open(client=client, motion_id=motion)
    assert open_res_2.status_code == status.HTTP_409_CONFLICT
    assert open_res_2.json()["detail"] == "motion was cancelled during anchoring"
    assert calls == []
    assert len(log_ranges) != 0
    assert all(f == t for f, t in log_ranges), log_ranges

    async with sessionmaker_factory() as checker:
        rc = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        assert rc is not None
        assert rc.anchored_tx == open_res.json()["tx_hash"]

    roster_res = await client.get(
        f"/motions/{motion}/roster", headers=bearer(service_token())
    )
    assert roster_res.status_code == status.HTTP_200_OK

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.cancelled


@pytest.mark.usefixtures("chain")
async def test_cancelled_retry_with_nothing_on_chain_does_not_broadcast(
    client: AsyncClient,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
):

    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    motion = uuid.uuid4()

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_503_SERVICE_UNAVAILABLE

    state_res = await client.get(f"/motions/{motion}", headers=bearer(service_token()))
    assert state_res.status_code == status.HTTP_200_OK
    data = cast(MotionStateResponseBody, state_res.json())
    assert data["motion_status"] == MotionStatus.anchoring

    cancel_res = await client.post(
        f"/motions/{motion}/cancel", headers=bearer(service_token())
    )
    assert cancel_res.status_code == status.HTTP_204_NO_CONTENT

    calls: list[int] = []

    async def fake_broadcast(*args: object, **kwargs: object) -> None:
        _ = args
        _ = kwargs
        calls.append(1)
        return

    monkeypatch.setattr(real_chain, "commit", fake_broadcast)

    open_res = await _open(client=client, motion_id=motion)
    assert open_res.status_code == status.HTTP_409_CONFLICT
    assert open_res.json()["detail"] == "motion is cancelled"
    assert calls == []

    async with sessionmaker_factory() as checker:
        rc = await checker.scalar(
            select(RosterCommitment).where(RosterCommitment.motion_id == motion)
        )
        assert rc is None

    roster_res = await client.get(
        f"/motions/{motion}/roster", headers=bearer(service_token())
    )
    assert roster_res.status_code == status.HTTP_409_CONFLICT
    assert roster_res.json()["detail"] == "motion was not opened"


async def test_open_on_a_cancelled_motion_the_read_fails(
    client: AsyncClient,
    make_motion: MakeMotion,
    chain: AsyncWeb3[AsyncHTTPProvider],
    dead_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=MotionStatus.cancelled)

    monkeypatch.setattr(chain.provider, "endpoint_uri", dead_url)

    with pytest.raises(real_chain.ChainUnavailableError):
        _ = await _open(client=client, motion_id=motion_id)
