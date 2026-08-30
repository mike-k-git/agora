from fastapi import status
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.deps import get_session
from app.main import app


async def test_health_ok_when_db_is_up(client: AsyncClient):
    r = await client.get("/health")
    assert r.status_code == status.HTTP_200_OK
    assert r.json() == {"status": "ok"}


async def test_health_returns_503_when_db_unreachable(client: AsyncClient):
    async def broken_session():
        engine = create_async_engine("postgresql+asyncpg://x:x@localhost:1/x")
        maker = async_sessionmaker(engine, expire_on_commit=False)
        async with maker() as session:
            yield session

    app.dependency_overrides[get_session] = broken_session

    r = await client.get("/health")
    assert r.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert r.json()["detail"] == "vms-db unreachable"
