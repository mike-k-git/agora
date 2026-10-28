import asyncio
import uuid
from asyncio import wait_for
from collections.abc import Mapping
from contextlib import AsyncExitStack
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import NoReturn, Protocol, cast

import pytest
from fastapi import status
from httpx import AsyncClient, Response
from pydantic import JsonValue, TypeAdapter
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import TxReceipt

from app import chain as real_chain
from app.config import settings
from app.main import app
from app.models import (
    BallotEvent,
    Decision,
    Motion,
    MotionStatus,
    Outcome,
    RosterCommitment,
)
from tests.conftest import MakeMotion, MakeTombstone, commit_stub
from tests.contract.loader import (
    auth_headers,
    case_files,
    case_id,
    expected_body,
    load_case,
    open_body,
    resolve_body,
    with_motion_id,
)
from tests.contract.matcher import mismatch
from tests.contract.models import Auth, Case
from tests.contract.paths import FIXTURES
from tests.contract.states import STATES, Ctx

_RESPONSE_BODY = TypeAdapter(dict[str, JsonValue])
CASE_FILES = case_files()
SEAL = FIXTURES / "motions-seal"
_EVENTS_ADDED = {
    "motions-ballots-cast/201-first-cast",
    "motions-ballots-cast/201-changed-choice",
    "motions-ballots-withdraw/204-withdrawn",
}


async def _ballot_events(
    sessionmaker_factory: async_sessionmaker[AsyncSession], motion_id: uuid.UUID
) -> int:
    async with sessionmaker_factory() as reader:
        return (
            await reader.execute(
                select(func.count())
                .select_from(BallotEvent)
                .where(BallotEvent.motion_id == motion_id)
            )
        ).scalar_one()


async def _status(
    sessionmaker_factory: async_sessionmaker[AsyncSession], motion_id: uuid.UUID
) -> MotionStatus:
    async with sessionmaker_factory() as reader:
        return (
            await reader.execute(
                select(Motion.motion_status).where(Motion.id == motion_id)
            )
        ).scalar_one()


async def _decision(
    sessionmaker_factory: async_sessionmaker[AsyncSession], motion_id: uuid.UUID
) -> (
    tuple[
        uuid.UUID,
        uuid.UUID,
        Outcome,
        Decimal,
        Decimal,
        bool,
        str,
        str,
        datetime,
        str,
        int,
    ]
    | None
):
    async with sessionmaker_factory() as reader:
        decision = await reader.scalar(
            select(Decision).where(Decision.motion_id == motion_id)
        )
        return (
            None
            if decision is None
            else (
                decision.id,
                decision.roster_commitment_id,
                decision.outcome,
                decision.tally_yes,
                decision.tally_no,
                decision.quorum_met,
                decision.sealed_root,
                decision.anchored_tx,
                decision.sealed_at,
                decision.signature,
                decision.preimage_version,
            )
        )


class MakeCtx(Protocol):
    def __call__(
        self,
        motion_id: uuid.UUID,
        *,
        body: Mapping[str, JsonValue] | None = None,
        request_path: str = "",
    ) -> Ctx: ...


@pytest.fixture
def make_ctx(
    client: AsyncClient,
    db_session: AsyncSession,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    make_motion: MakeMotion,
    monkeypatch: pytest.MonkeyPatch,
    make_tombstone: MakeTombstone,
) -> MakeCtx:
    def _make(
        motion_id: uuid.UUID,
        *,
        body: Mapping[str, JsonValue] | None = None,
        request_path: str = "",
    ) -> Ctx:
        return Ctx(
            client=client,
            db_session=db_session,
            sessionmaker_factory=sessionmaker_factory,
            chain=chain,
            contract=contract,
            make_motion=make_motion,
            monkeypatch=monkeypatch,
            motion_id=motion_id,
            body=body or {},
            open_body=open_body(motion_id),
            request_path=request_path,
            make_tombstone=make_tombstone,
        )

    return _make


def _assert_matches(case: Case, response: Response, motion_id: uuid.UUID):
    assert response.status_code == case.response.status, response.text
    if case.response.body is None:
        assert response.content == b"", response.text
    else:
        found = mismatch(
            expected_body(case.response.body, motion_id),
            _RESPONSE_BODY.validate_json(response.content),
        )
        assert found is None, f"mismatch at {found}: {response.text}"


async def _request(
    client: AsyncClient,
    case: Case,
    path: str,
    body: Mapping[str, JsonValue] | None = None,
) -> Response:
    return await wait_for(
        client.request(
            case.request.method,
            path,
            json=body,
            headers=auth_headers(case.request.auth),
        ),
        10,
    )


@pytest.mark.parametrize("path", CASE_FILES, ids=[case_id(p) for p in CASE_FILES])
async def test_case(
    path: Path,
    client: AsyncClient,
    make_ctx: MakeCtx,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    case = load_case(path)
    motion_id = uuid.uuid4()
    body = resolve_body(case, path.parent, motion_id)
    path_sent = with_motion_id(case.request.path, motion_id)
    ctx = make_ctx(motion_id, body=body, request_path=path_sent)
    async with STATES[case.state](ctx):
        before = await _ballot_events(sessionmaker_factory, motion_id)
        response = await _request(client, case, path_sent, body)
    after = await _ballot_events(sessionmaker_factory, motion_id)
    if body is None:
        assert response.request.content == b"", response.request.content
    _assert_matches(case, response, motion_id)
    expected = 1 if case_id(path) in _EVENTS_ADDED else 0
    assert after - before == expected


@pytest.mark.parametrize(
    "motion_status",
    [MotionStatus.sealing, MotionStatus.sealed],
)
async def test_409_sealing_holds_for_status(
    client: AsyncClient,
    make_motion: MakeMotion,
    motion_status: MotionStatus,
):
    case = load_case(FIXTURES / "motions-cancel/409-sealing.json")
    motion_id = uuid.uuid4()
    _ = await make_motion(id=motion_id, motion_status=motion_status)
    response = await client.request(
        case.request.method,
        with_motion_id(case.request.path, motion_id),
        headers=auth_headers(case.request.auth),
    )
    _assert_matches(case, response, motion_id)


async def test_open_retry_that_returns_200_after_an_older_anchor_reaches_the_chain(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    real_commit: real_chain.Commit = real_chain.commit

    @commit_stub
    async def die_before_broadcast(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        raise RuntimeError("broadcast fails")

    monkeypatch.setattr(real_chain, "commit", die_before_broadcast)

    motion_id = uuid.uuid4()
    r = await client.post(
        "/motions/open", json=open_body(motion_id), headers=auth_headers(Auth.SERVICE)
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "anchoring did not complete, motion is in 'anchoring'"

    values: list[bytes] = []

    @commit_stub
    async def anchor_with_insufficient_funds(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> NoReturn:
        _ = w3
        _ = contract
        _ = motion_id
        _ = kind
        _ = key
        _ = chain_id
        _ = nonce_lock
        values.append(value)
        raise real_chain.InsufficientFundsError()

    monkeypatch.setattr(real_chain, "commit", anchor_with_insufficient_funds)

    r = await client.post(
        "/motions/open", json=open_body(motion_id), headers=auth_headers(Auth.SERVICE)
    )
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert (
        r.json()["detail"]
        == "anchor wallet has insufficient funds, motion is in 'anchoring'"
    )
    assert len(values) == 1

    receipt = await real_commit(
        chain,
        contract,
        motion_id,
        real_chain.Kind.ROSTER_ROOT,
        values[0],
        settings.anchor_wallet_private_key,
        settings.chain_id,
        nonce_lock=cast(asyncio.Lock, app.state.nonce_lock),
    )
    tx_a = receipt["transactionHash"].hex()

    r = await client.post(
        "/motions/open", json=open_body(motion_id), headers=auth_headers(Auth.SERVICE)
    )
    assert r.status_code == status.HTTP_200_OK
    assert tx_a == r.json()["tx_hash"]


async def test_a_lock_before_the_sealing_transition_keeps_open(
    client: AsyncClient,
    make_ctx: MakeCtx,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    case = load_case(SEAL / "503-lock.json")
    motion_id = uuid.uuid4()
    path = with_motion_id(case.request.path, motion_id)
    async with STATES[case.state](make_ctx(motion_id, request_path=path)):
        response = await _request(client, case, path)
    _assert_matches(case, response, motion_id)
    assert await _status(sessionmaker_factory, motion_id) == MotionStatus.open
    assert await _decision(sessionmaker_factory, motion_id) is None


@pytest.mark.usefixtures("chain")
async def test_a_lock_after_the_sealing_transition_keeps_sealing(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    motion_id = uuid.uuid4()
    r = await client.post(
        "/motions/open", json=open_body(motion_id), headers=auth_headers(Auth.SERVICE)
    )
    assert r.status_code == status.HTTP_200_OK

    real_commit: real_chain.Commit = real_chain.commit
    held = AsyncExitStack()

    @commit_stub
    async def anchor_with_competitor(
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: real_chain.Kind,
        value: bytes,
        key: str,
        chain_id: int,
        *,
        nonce_lock: asyncio.Lock,
    ) -> TxReceipt:
        receipt = await real_commit(
            w3,
            contract,
            motion_id,
            kind,
            value,
            key,
            chain_id,
            nonce_lock=nonce_lock,
        )
        competitor = await held.enter_async_context(sessionmaker_factory())
        _ = await competitor.execute(
            select(Motion).where(Motion.id == motion_id).with_for_update(read=True)
        )
        return receipt

    monkeypatch.setattr(real_chain, "commit", anchor_with_competitor)

    async with held:
        response = await wait_for(
            client.post(
                f"/motions/{motion_id}/seal", headers=auth_headers(Auth.SERVICE)
            ),
            10,
        )

    assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert response.json()["detail"] == "lock is not available"
    assert await _status(sessionmaker_factory, motion_id) == MotionStatus.sealing
    assert await _decision(sessionmaker_factory, motion_id) is None

    response = await client.get(
        f"/motions/{motion_id}", headers=auth_headers(Auth.SERVICE)
    )
    assert response.status_code == status.HTTP_200_OK
    assert response.json()["motion_status"] == MotionStatus.sealing
    assert response.json()["anchored_tx"] is None
    assert response.json()["on_chain"] is True


async def test_a_replayed_seal_keeps_the_decision(
    client: AsyncClient,
    make_ctx: MakeCtx,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
):
    case = load_case(SEAL / "200-replayed.json")
    motion_id = uuid.uuid4()
    path = with_motion_id(case.request.path, motion_id)
    async with STATES[case.state](make_ctx(motion_id, request_path=path)):
        before = await _decision(sessionmaker_factory, motion_id)
        response = await _request(client, case, path)
    _assert_matches(case, response, motion_id)
    assert before is not None
    assert await _decision(sessionmaker_factory, motion_id) == before
    assert response.json()["tx_hash"] == before[7]
    assert await _status(sessionmaker_factory, motion_id) == MotionStatus.sealed


@pytest.mark.parametrize(
    ("state", "motion_status"),
    [("sealing", MotionStatus.sealing), ("sealed", MotionStatus.sealed)],
)
async def test_an_exact_open_after_a_seal_returns_the_roster_tx_hash(
    client: AsyncClient,
    make_ctx: MakeCtx,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    state: str,
    motion_status: MotionStatus,
):
    motion_id = uuid.uuid4()
    ctx = make_ctx(motion_id)
    async with STATES[state](ctx):
        async with sessionmaker_factory() as reader:
            stored = await reader.scalar(
                select(RosterCommitment.anchored_tx).where(
                    RosterCommitment.motion_id == motion_id
                )
            )
        response = await wait_for(
            client.post(
                "/motions/open", json=ctx.open_body, headers=auth_headers(Auth.SERVICE)
            ),
            10,
        )
    assert response.status_code == status.HTTP_200_OK
    assert stored is not None
    assert response.json()["tx_hash"] == stored
    assert await _status(sessionmaker_factory, motion_id) == motion_status
