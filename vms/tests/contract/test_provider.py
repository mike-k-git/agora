import uuid
from asyncio import wait_for
from pathlib import Path

import pytest
from httpx import AsyncClient
from pydantic import JsonValue, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.contract import AsyncContract

from tests.conftest import MakeMotion, MakeTombstone
from tests.contract.loader import (
    auth_headers,
    case_files,
    case_id,
    load_case,
    resolve_body,
)
from tests.contract.matcher import mismatch
from tests.contract.states import STATES, Ctx

_RESPONSE_BODY = TypeAdapter(dict[str, JsonValue])
CASE_FILES = case_files()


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
    ctx = Ctx(
        client=client,
        db_session=db_session,
        sessionmaker_factory=sessionmaker_factory,
        chain=chain,
        contract=contract,
        make_motion=make_motion,
        monkeypatch=monkeypatch,
        motion_id=motion_id,
        body=body,
        request_path=case.request.path,
        make_tombstone=make_tombstone,
    )

    async with STATES[case.state](ctx):
        response = await wait_for(
            client.request(
                case.request.method,
                case.request.path,
                json=body,
                headers=auth_headers(case.request.auth),
            ),
            10,
        )

    assert response.status_code == case.response.status, response.text

    if case.response.body is None:
        assert response.content == b"", response.text
    else:
        found = mismatch(
            case.response.body,
            _RESPONSE_BODY.validate_json(response.content),
        )
        assert found is None, f"mismatch at {found}: {response.text}"
