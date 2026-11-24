import asyncio
import json
import os
import socket
import uuid
from collections.abc import AsyncIterator, Callable, Mapping
from decimal import Decimal
from functools import partial
from pathlib import Path
from typing import NoReturn, Protocol, cast, final

import aiohttp
import pytest
import pytest_asyncio
from eth_typing import BlockIdentifier
from httpx import ASGITransport, AsyncClient
from sqlalchemy import URL, event, make_url, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider
from web3.types import EventData

from app import chain as real_chain
from app import main as app_main
from app.base import Base
from app.chain import Chain, connect, verify, writer_address
from app.config import settings
from app.db import ENGINE_ARGS
from app.deps import ContractDep, NonceLockDep, W3Dep, get_chain, get_session
from app.fixtures import FIXTURE_ROSTER
from app.log import JsonFormatter
from app.main import app
from app.models import ErasedSubject, Motion, MotionStatus, QuorumBasis, RosterEntry
from app.schemas import RosterRow
from tests.auth_helpers import (
    ERASURE_PRIVATE_KEY,
    SERVICE_PRIVATE_KEY,
    USER_PRIVATE_KEY,
    public_key,
)
from tests.driver import Driver
from tests.fault_chain import FaultChain, Faults
from tests.payloads import DEFAULT_QUORUM_THRESHOLD, DEFAULT_THRESHOLD
from tests.shell import run_alembic

TEST_DATABASE_URL = os.environ["TEST_DATABASE_URL"]


class _DeadCall:
    async def call(self, block_identifier: BlockIdentifier = "latest") -> NoReturn:
        _ = block_identifier
        raise aiohttp.ClientConnectionError("rpc down")


class _DeadFunction:
    def commitments(self, _subject_id: bytes, _kind: int) -> _DeadCall:
        return _DeadCall()


@final
class DeadContract:
    functions = _DeadFunction()


@pytest.fixture(scope="session")
def runtime_url() -> URL:
    test_url = make_url(TEST_DATABASE_URL)
    runtime = make_url(str(settings.database_dsn)).set(database=test_url.database)
    assert runtime.username
    for cmd, target in (("downgrade", "base"), ("upgrade", "head")):
        run_alembic(
            cmd,
            target,
            app_db_user=runtime.username,
        )
    return runtime


@pytest_asyncio.fixture
async def db_engine(runtime_url: URL) -> AsyncIterator[AsyncEngine]:
    _ = runtime_url

    engine = create_async_engine(TEST_DATABASE_URL, **ENGINE_ARGS)
    try:
        yield engine
    finally:
        async with engine.begin() as conn:
            names = ", ".join(
                [
                    conn.dialect.identifier_preparer.format_table(table)
                    for table in Base.metadata.sorted_tables
                ]
            )
            _ = await conn.execute(text(f"TRUNCATE {names} RESTART IDENTITY CASCADE"))
        await engine.dispose()


@pytest_asyncio.fixture
async def db_session(db_engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    maker = async_sessionmaker(db_engine, expire_on_commit=False)
    async with maker() as session:
        yield session


@pytest_asyncio.fixture
async def sessionmaker_factory(
    db_engine: AsyncEngine,
) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest_asyncio.fixture
async def runtime_engine(
    db_engine: AsyncEngine, runtime_url: URL
) -> AsyncIterator[AsyncEngine]:
    _ = db_engine
    engine = create_async_engine(runtime_url, **ENGINE_ARGS)
    try:
        yield engine
    finally:
        await engine.dispose()


@pytest_asyncio.fixture
async def client(runtime_engine: AsyncEngine) -> AsyncIterator[AsyncClient]:
    maker = async_sessionmaker(runtime_engine, expire_on_commit=False)

    async def override_get_session():
        async with maker() as session:
            yield session

    app.dependency_overrides[get_session] = override_get_session
    app.state.user_key = public_key(USER_PRIVATE_KEY)
    app.state.service_key = public_key(SERVICE_PRIVATE_KEY)
    app.state.erasure_key = public_key(ERASURE_PRIVATE_KEY)
    transport = ASGITransport(app=app)
    try:
        async with AsyncClient(transport=transport, base_url="http://test") as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()
        app.state.user_key = ""
        app.state.service_key = ""
        app.state.erasure_key = ""


@pytest.fixture
def statements(runtime_engine: AsyncEngine) -> list[str]:
    seen: list[str] = []

    def record(
        _conn: object,
        _cursor: object,
        statement: str,
        _parameters: object,
        _context: object,
        _executemany: object,
    ) -> None:
        seen.append(statement)

    event.listen(runtime_engine.sync_engine, "before_cursor_execute", record)
    return seen


@pytest_asyncio.fixture
async def api(client: AsyncClient) -> Driver:
    return Driver(client)


@pytest_asyncio.fixture
async def anvil() -> AsyncIterator[tuple[AsyncWeb3[AsyncHTTPProvider], AsyncContract]]:
    w3, contract = connect(
        settings.rpc_url,
        settings.anchor_contract_address,
        Path(app_main.__file__).parent / "Anchors.abi.json",
    )
    if not await w3.is_connected():
        pytest.skip("Anvil not reachable at RPC_URL")
    await verify(
        w3,
        contract,
        settings.chain_id,
        writer_address(settings.anchor_wallet_private_key),
        settings.anchor_deploy_block,
    )
    app.state.w3, app.state.contract = w3, contract
    app.state.nonce_lock = asyncio.Lock()
    try:
        yield w3, contract
    finally:
        await w3.provider.disconnect()
        del app.state.w3
        del app.state.contract
        del app.state.nonce_lock


@pytest_asyncio.fixture
async def chain(
    anvil: tuple[AsyncWeb3[AsyncHTTPProvider], AsyncContract],
) -> AsyncWeb3[AsyncHTTPProvider]:
    return anvil[0]


@pytest_asyncio.fixture
async def contract(
    anvil: tuple[AsyncWeb3[AsyncHTTPProvider], AsyncContract],
) -> AsyncContract:
    return anvil[1]


class MakeMotion(Protocol):
    async def __call__(
        self,
        *,
        id: uuid.UUID | None = ...,
        threshold: Decimal = ...,
        quorum_basis: QuorumBasis = ...,
        quorum_threshold: Decimal = ...,
        motion_status: MotionStatus = ...,
        roster: list[RosterRow] = ...,
    ) -> Motion: ...


@pytest_asyncio.fixture
async def make_motion(db_session: AsyncSession) -> MakeMotion:
    async def _make_motion(
        *,
        id: uuid.UUID | None = None,
        threshold: Decimal = DEFAULT_THRESHOLD,
        quorum_basis: QuorumBasis = QuorumBasis.headcount,
        quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
        motion_status: MotionStatus = MotionStatus.open,
        roster: list[RosterRow] = FIXTURE_ROSTER,
    ) -> Motion:
        motion = Motion(
            id=id if id else uuid.uuid4(),
            threshold=threshold,
            quorum_basis=quorum_basis,
            quorum_threshold=quorum_threshold,
            motion_status=motion_status,
        )
        db_session.add(motion)
        await db_session.flush()

        for entry in roster:
            row = RosterEntry(
                motion_id=motion.id,
                user_id=entry.user_id,
                unit_id=entry.unit_id,
                weight=entry.weight,
            )
            db_session.add(row)

        await db_session.commit()
        return motion

    return _make_motion


class MakeTombstone(Protocol):
    async def __call__(
        self,
        *,
        event_id: uuid.UUID,
        subject_id: uuid.UUID,
        erased_at: str = "2026-08-11T10:00:00.000Z",
    ) -> None: ...


@pytest_asyncio.fixture
async def make_tombstone(db_session: AsyncSession) -> MakeTombstone:
    async def _make_tombstone(
        *,
        event_id: uuid.UUID,
        subject_id: uuid.UUID,
        erased_at: str = "2026-08-11T10:00:00.000Z",
    ):
        db_session.add(
            ErasedSubject(
                subject_id=subject_id,
                erased_at=erased_at,
                event_id=event_id,
                type="core.account-erased.v1",
                schema_version=1,
            )
        )
        await db_session.commit()

    return _make_tombstone


@pytest.fixture
def dead_url() -> str:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = cast(int, s.getsockname()[1])
    return f"http://127.0.0.1:{port}"


async def read_body(
    reader: asyncio.StreamReader,
) -> dict[str, object]:
    head = await reader.readuntil(b"\r\n\r\n")
    length = 0
    for line in head.split(b"\r\n"):
        if line.lower().startswith(b"content-length:"):
            length = int(line.partition(b":")[2])
    body = cast(
        dict[str, object],
        json.loads(await reader.readexactly(length)),
    )
    return body


async def answer_bad_gateway(
    reader: asyncio.StreamReader, writer: asyncio.StreamWriter
) -> None:
    _ = await read_body(reader)
    status_head = (
        "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
    writer.write(status_head.encode())
    await writer.drain()
    writer.close()


async def answer_rpc_error(
    error: Mapping[str, object],
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
) -> None:
    body = await read_body(reader)
    if body["method"] == "eth_blockNumber":
        answer = {"jsonrpc": "2.0", "id": body["id"], "result": "0x1"}
    else:
        answer = {
            "jsonrpc": "2.0",
            "id": body["id"],
            "error": error,
        }
    payload = json.dumps(answer).encode()
    status_head = (
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
        + f"{len(payload)}\r\nConnection: close\r\n\r\n"
    )
    writer.write(status_head.encode() + payload)
    await writer.drain()
    writer.close()


@pytest_asyncio.fixture
async def rpc_error_url() -> AsyncIterator[str]:
    error = {"code": -32000, "message": "header not found"}
    server = await asyncio.start_server(
        partial(answer_rpc_error, error), "127.0.0.1", 0
    )
    port = cast(int, server.sockets[0].getsockname()[1])
    async with server:
        yield f"http://127.0.0.1:{port}"


PATH_MARKER = "pathmarker7f3a"
QUERY_MARKER = "querymarker91c2"
MESSAGE_MARKER = "messagemarker55d0"
DATA_MARKER = "datamarker0e77aa"

LEAK_MARKERS = [PATH_MARKER, QUERY_MARKER, MESSAGE_MARKER, DATA_MARKER]


@pytest_asyncio.fixture(params=["http_error", "rpc_error"])
async def leaky_node(request: pytest.FixtureRequest) -> AsyncIterator[tuple[str, str]]:
    category = cast(str, request.param)
    if category == "http_error":
        handler = answer_bad_gateway
        suffix = "/" + PATH_MARKER + "?key=" + QUERY_MARKER
    else:
        handler = partial(
            answer_rpc_error,
            {"code": -32000, "message": MESSAGE_MARKER, "data": [DATA_MARKER]},
        )
        suffix = ""
    server = await asyncio.start_server(handler, "127.0.0.1", 0)
    port = cast(int, server.sockets[0].getsockname()[1])
    async with server:
        yield f"http://127.0.0.1:{port}{suffix}", category


@pytest.fixture
def json_lines(caplog: pytest.LogCaptureFixture) -> Callable[[], list[dict[str, str]]]:
    def lines() -> list[dict[str, str]]:
        return [json.loads(JsonFormatter().format(r)) for r in caplog.records]

    return lines


type LogRanges = list[tuple[BlockIdentifier, BlockIdentifier]]


@pytest.fixture
def log_ranges(
    monkeypatch: pytest.MonkeyPatch,
) -> LogRanges:
    real = real_chain.committed_logs

    ranges: LogRanges = []

    async def spy(
        contract: AsyncContract,
        motion_id: uuid.UUID,
        *,
        kind: real_chain.Kind | None = None,
        from_block: BlockIdentifier = 0,
        to_block: BlockIdentifier = "latest",
    ) -> list[EventData]:
        ranges.append((from_block, to_block))
        return await real(
            contract, motion_id, kind=kind, from_block=from_block, to_block=to_block
        )

    monkeypatch.setattr(real_chain, "committed_logs", spy)
    return ranges


@pytest_asyncio.fixture
async def faults(
    anvil: tuple[AsyncWeb3[AsyncHTTPProvider], AsyncContract],
    sessionmaker_factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[Faults]:
    _ = anvil
    f = Faults(sessionmaker_factory)

    def override(w3: W3Dep, contract: ContractDep, lock: NonceLockDep) -> Chain:
        return FaultChain(get_chain(w3, contract, lock), f)

    app.dependency_overrides[get_chain] = override
    yield f
    _ = app.dependency_overrides.pop(get_chain, None)
