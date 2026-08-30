import pytest
from fastapi import status
from httpx import ASGITransport, AsyncClient

from app.config import Settings
from app.main import app, create_app


async def test_disabled_app_404s_docs_redoc_and_schema():
    disabled = create_app(openapi_enabled=False)
    async with AsyncClient(
        transport=ASGITransport(app=disabled), base_url="http://test"
    ) as client:
        for path in ("/docs", "/redoc", "/openapi.json"):
            r = await client.get(path)
            assert r.status_code == status.HTTP_404_NOT_FOUND


async def test_enabled_app_serves_docs_redoc_and_schema():
    enabled = create_app(openapi_enabled=True)
    async with AsyncClient(
        transport=ASGITransport(app=enabled), base_url="http://test"
    ) as client:
        for path in ("/docs", "/redoc", "/openapi.json"):
            r = await client.get(path)
            assert r.status_code == status.HTTP_200_OK


def test_real_app_has_openapi_enabled_in_dev():
    assert app.openapi_url is not None


def test_settings_defaults_openapi_disabled_when_unset(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("OPENAPI_ENABLED", raising=False)
    assert Settings().openapi_enabled is False
