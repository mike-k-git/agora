import uuid
from asyncio import wait_for
from pathlib import Path

import pytest
from httpx import AsyncClient, Response
from pydantic import JsonValue, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract

from app.models import MotionStatus
from tests.conftest import MakeMotion, MakeTombstone
from tests.contract.loader import (
    auth_headers,
    case_files,
    case_id,
    load_case,
    open_body,
    resolve_body,
    with_motion_id,
)
from tests.contract.matcher import mismatch
from tests.contract.models import Case
from tests.contract.paths import FIXTURES
from tests.contract.states import STATES, Ctx

_RESPONSE_BODY = TypeAdapter(dict[str, JsonValue])
CASE_FILES = case_files()


def _assert_matches(case: Case, response: Response):
    assert response.status_code == case.response.status, response.text
    if case.response.body is None:
        assert response.content == b"", response.text
    else:
        found = mismatch(
            case.response.body,
            _RESPONSE_BODY.validate_json(response.content),
        )
        assert found is None, f"mismatch at {found}: {response.text}"


@pytest.mark.parametrize("path", CASE_FILES, ids=[case_id(p) for p in CASE_FILES])
async def test_case(
    path: Path,
    client: AsyncClient,
    db_session: AsyncSession,
    sessionmaker_factory: async_sessionmaker[AsyncSession],
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    make_motion: MakeMotion,
    monkeypatch: pytest.MonkeyPatch,
    make_tombstone: MakeTombstone,
):
    case = load_case(path)
    motion_id = uuid.uuid4()
    body = resolve_body(case, path.parent, motion_id)
    path_sent = with_motion_id(case.request.path, motion_id)
    ctx = Ctx(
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
        request_path=path_sent,
        make_tombstone=make_tombstone,
    )

    async with STATES[case.state](ctx):
        response = await wait_for(
            client.request(
                case.request.method,
                path_sent,
                json=body,
                headers=auth_headers(case.request.auth),
            ),
            10,
        )

    if body is None:
        assert response.request.content == b"", response.request.content

    _assert_matches(case, response)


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
    _assert_matches(case, response)
