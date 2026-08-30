import uuid
from types import SimpleNamespace
from typing import cast

import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from starlette.requests import Request

from app.deps import current_service
from tests.auth_helpers import SERVICE_PRIVATE_KEY, USER_PRIVATE_KEY, mint, public_key


async def test_user_token_rejected_at_service_returns_401():
    service_pub = public_key(SERVICE_PRIVATE_KEY)
    user_token = mint(
        USER_PRIVATE_KEY,
        iss="core",
        aud="cast-withdraw",
        typ="voting-user+jwt",
        sub=uuid.uuid4(),
    )
    req = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(service_key=service_pub))
    )
    creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=user_token)
    with pytest.raises(HTTPException) as e:
        _ = await current_service(cast(Request, cast(object, req)), creds)
    assert e.value.status_code == 401

    headers = e.value.headers
    assert headers is not None
    assert headers["WWW-Authenticate"] == (
        'Bearer realm="voting-engine", error="invalid_token", '
        'error_description="The access token is invalid"'
    )
