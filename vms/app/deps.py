import uuid
from collections.abc import AsyncIterable
from typing import Annotated, Any

import jwt
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncWeb3
from web3.contract import AsyncContract

from app.auth import verify_token
from app.config import TokenPolicy, settings
from app.db import AsyncSessionLocal
from app.models import Motion


async def get_session() -> AsyncIterable[AsyncSession]:
    async with AsyncSessionLocal() as session:
        yield session


SessionDep = Annotated[AsyncSession, Depends(get_session)]


def get_w3(request: Request) -> AsyncWeb3:
    return request.app.state.w3


W3Dep = Annotated[AsyncWeb3, Depends(get_w3)]


def get_contract(request: Request) -> AsyncContract:
    return request.app.state.contract


ContractDep = Annotated[AsyncContract, Depends(get_contract)]


async def get_motion(motion_id: uuid.UUID, session: SessionDep) -> Motion:
    motion = await session.scalar(select(Motion).where(Motion.id == motion_id))

    if motion is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="unknown motion")

    return motion


MotionDep = Annotated[Motion, Depends(get_motion)]

CHALLENGE_NO_CREDENTIAL = 'Bearer realm="voting-engine"'
CHALLENGE_INVALID_TOKEN = (
    'Bearer realm="voting-engine", error="invalid_token", '
    'error_description="The access token is invalid"'
)


def require_bearer(
    creds: Annotated[
        HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))
    ],
) -> HTTPAuthorizationCredentials:
    if creds is None:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": CHALLENGE_NO_CREDENTIAL},
        )
    return creds


type Creds = Annotated[HTTPAuthorizationCredentials, Depends(require_bearer)]


def _verify_token(
    creds: Creds, policy: TokenPolicy, key: EllipticCurvePublicKey
) -> dict[str, Any]:
    try:
        claims = verify_token(
            creds.credentials,
            key,
            audience=policy.audience_key,
            issuer=settings.issuer,
            typ=policy.typ,
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="invalid_token",
            headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
        ) from exc
    return claims


async def current_user_id(request: Request, creds: Creds) -> uuid.UUID:
    claims = _verify_token(creds, settings.user_token, request.app.state.user_key)
    try:
        return uuid.UUID(claims["sub"])
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="invalid_token",
            headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
        ) from exc


async def current_service(request: Request, creds: Creds) -> str:
    claims = _verify_token(creds, settings.service_token, request.app.state.service_key)
    return claims["sub"]


async def current_erasure_caller(request: Request, creds: Creds) -> str:
    claims = _verify_token(creds, settings.erasure_token, request.app.state.erasure_key)
    return claims["sub"]


CurrentUserDep = Annotated[uuid.UUID, Depends(current_user_id)]
CurrentServiceDep = Annotated[str, Depends(current_service)]
ErasureCallerDep = Annotated[str, Depends(current_erasure_caller)]
