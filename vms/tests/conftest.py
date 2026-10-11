import asyncio
import os
import subprocess
import sys
import uuid
from collections.abc import AsyncIterator
from decimal import Decimal
from pathlib import Path
from typing import Protocol

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import URL, make_url, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider

from app import main as app_main
from app.base import Base
from app.chain import Commit, connect, verify, writer_address
from app.config import settings
from app.db import ENGINE_ARGS
from app.deps import get_session
from app.fixtures import FIXTURE_ROSTER
from app.main import app
from app.models import ErasedSubject, Motion, MotionStatus, QuorumBasis, RosterEntry
from app.schemas import RosterRow
from tests.auth_helpers import (
    ERASURE_PRIVATE_KEY,
    SERVICE_PRIVATE_KEY,
    USER_PRIVATE_KEY,
    public_key,
)
from tests.payloads import DEFAULT_QUORUM_THRESHOLD, DEFAULT_THRESHOLD

TEST_DATABASE_URL = os.environ["TEST_DATABASE_URL"]
VMS_ROOT = Path(__file__).parent.parent


@pytest.fixture(scope="session")
def runtime_url() -> URL:
    test_url = make_url(TEST_DATABASE_URL)
    assert test_url.database
    if not test_url.database.endswith("_test"):
        raise RuntimeError(
            "refusing to run destructive schema setup against a non-test database"
        )
    runtime = make_url(str(settings.database_dsn)).set(database=test_url.database)
    env = os.environ.copy()
    env["DATABASE_URL"] = TEST_DATABASE_URL
    assert runtime.username
    env["APP_DB_USER"] = runtime.username
    for cmd, target in (("downgrade", "base"), ("upgrade", "head")):
        result = subprocess.run(
            [sys.executable, "-m", "alembic", cmd, target],
            cwd=VMS_ROOT,
            env=env,
            capture_output=True,
            text=True,
        )
        assert result.returncode == 0, (
            f"failed to run alembic {cmd} {target}. Error: "
            f"{(result.stderr.splitlines() or [''])[-1]}.\n{result.stderr}"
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
async def client(
    db_engine: AsyncEngine, runtime_url: URL
) -> AsyncIterator[AsyncClient]:
    _ = db_engine
    runtime_engine = create_async_engine(runtime_url, **ENGINE_ARGS)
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
        await runtime_engine.dispose()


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


def commit_stub(f: Commit) -> Commit:
    return f
