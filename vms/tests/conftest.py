import json
import os
import uuid
from decimal import Decimal
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from web3 import AsyncWeb3, Web3

from app import main as app_main
from app.config import settings
from app.db import ENGINE_ARGS, Base
from app.deps import get_session
from app.fixtures import FIXTURE_ROSTER
from app.main import app
from app.models import ErasedSubject, Motion, MotionStatus, QuorumBasis, RosterEntry
from tests.auth_helpers import SERVICE_PRIVATE_KEY, USER_PRIVATE_KEY, public_key

TEST_DATABASE_URL = os.environ["TEST_DATABASE_URL"]


@pytest_asyncio.fixture
async def db_engine():
    assert (
        "_test" in TEST_DATABASE_URL and str(settings.database_dsn) != TEST_DATABASE_URL
    ), "refusing to run destructive schema setup against a non-test database"

    engine = create_async_engine(
        TEST_DATABASE_URL,
        connect_args=ENGINE_ARGS,
    )
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield engine
    finally:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
        await engine.dispose()


@pytest_asyncio.fixture
async def db_session(db_engine):
    maker = async_sessionmaker(db_engine, expire_on_commit=False)
    async with maker() as session:
        yield session


@pytest_asyncio.fixture
async def sessionmaker_factory(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest_asyncio.fixture
async def client(db_engine):
    maker = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_session():
        async with maker() as session:
            yield session

    app.dependency_overrides[get_session] = override_get_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def chain():
    w3 = AsyncWeb3(AsyncWeb3.AsyncHTTPProvider(settings.rpc_url))
    if not await w3.is_connected():
        pytest.skip("Anvil not reachable at RPC_URL")

    abi = json.loads((Path(app_main.__file__).parent / "Anchors.abi.json").read_text())[
        "abi"
    ]

    contract = w3.eth.contract(
        address=Web3.to_checksum_address(settings.anchor_contract_address),
        abi=abi,
    )
    app.state.w3 = w3
    app.state.contract = contract
    try:
        yield w3
    finally:
        await w3.provider.disconnect()


@pytest_asyncio.fixture
async def auth_keys():
    app.state.user_key = public_key(USER_PRIVATE_KEY)
    app.state.service_key = public_key(SERVICE_PRIVATE_KEY)
    app.state.erasure_key = public_key(SERVICE_PRIVATE_KEY)
    yield
    app.state.user_key = ""
    app.state.service_key = ""
    app.state.erasure_key = ""


@pytest_asyncio.fixture
async def make_motion(db_session):
    async def _make_motion(
        *,
        id: uuid.UUID | None = None,
        threshold=Decimal("0.5000"),
        quorum_basis=QuorumBasis.headcount,
        quorum_threshold=Decimal("0.5000"),
        motion_status=MotionStatus.open,
        roster=FIXTURE_ROSTER,
    ):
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


@pytest_asyncio.fixture
async def make_tombstone(db_session):
    async def _make_tombstone(
        *, event_id, subject_id, erased_at="2026-08-11T10:00:00.000Z"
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
