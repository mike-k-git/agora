import asyncio
import uuid
from collections.abc import AsyncIterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, cast

import jwt
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePublicKey
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider

from app import chain
from app.auth import Claims, verify_token
from app.config import USER_TOKEN_MAX_LIFETIME, TokenPolicy, settings
from app.db import AsyncSessionLocal
from app.models import Motion

USER_BEARER = HTTPBearer(
    auto_error=False,
    scheme_name="UserToken",
    bearerFormat="JWT",
    description=f"iss: '{settings.issuer}', "
    + f"aud: '{settings.user_token.audience_key}', "
    + f"typ: '{settings.user_token.typ}', exp: int (required), sub: uuid (required)",
)

SERVICE_BEARER = HTTPBearer(
    auto_error=False,
    scheme_name="ServiceToken",
    bearerFormat="JWT",
    description=f"iss: '{settings.issuer}', "
    + f"aud: '{settings.service_token.audience_key}', "
    + f"typ: '{settings.service_token.typ}', exp: int (required)",
)

ERASURE_BEARER = HTTPBearer(
    auto_error=False,
    scheme_name="ErasureToken",
    bearerFormat="JWT",
    description=f"iss: '{settings.issuer}', "
    + f"aud: '{settings.erasure_token.audience_key}', "
    + f"typ: '{settings.erasure_token.typ}', exp: int (required)",
)


@dataclass(frozen=True, slots=True)
class AppState:
    w3: AsyncWeb3[AsyncHTTPProvider]
    contract: AsyncContract
    nonce_lock: asyncio.Lock
    user_key: EllipticCurvePublicKey
    service_key: EllipticCurvePublicKey
    erasure_key: EllipticCurvePublicKey


def app_state(request: Request) -> AppState:
    return cast(AppState, cast(object, cast(FastAPI, request.app).state))


def set_app_state(app: FastAPI, state: AppState) -> None:
    app.state.w3 = state.w3
    app.state.contract = state.contract
    app.state.user_key = state.user_key
    app.state.service_key = state.service_key
    app.state.erasure_key = state.erasure_key
    app.state.nonce_lock = state.nonce_lock


async def get_session() -> AsyncIterable[AsyncSession]:
    async with AsyncSessionLocal() as session:
        yield session


SessionDep = Annotated[AsyncSession, Depends(get_session)]


def get_w3(request: Request) -> AsyncWeb3[AsyncHTTPProvider]:
    return app_state(request).w3


W3Dep = Annotated[AsyncWeb3[AsyncHTTPProvider], Depends(get_w3)]


def get_contract(request: Request) -> AsyncContract:
    return app_state(request).contract


ContractDep = Annotated[AsyncContract, Depends(get_contract)]


def get_nonce_lock(request: Request) -> asyncio.Lock:
    return app_state(request).nonce_lock


NonceLockDep = Annotated[asyncio.Lock, Depends(get_nonce_lock)]


def get_chain(
    w3: W3Dep, contract: ContractDep, nonce_lock: NonceLockDep
) -> chain.Web3Chain:
    return chain.Web3Chain(
        w3,
        contract,
        settings.anchor_wallet_private_key,
        settings.chain_id,
        settings.anchor_deploy_block,
        nonce_lock=nonce_lock,
    )


ChainDep = Annotated[chain.Chain, Depends(get_chain)]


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


def require_bearer(bearer: HTTPBearer):
    def _require_bearer(
        creds: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    ):
        if creds is None:
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED,
                headers={"WWW-Authenticate": CHALLENGE_NO_CREDENTIAL},
            )
        return creds

    return _require_bearer


type UserCreds = Annotated[
    HTTPAuthorizationCredentials, Depends(require_bearer(USER_BEARER))
]

type ServiceCreds = Annotated[
    HTTPAuthorizationCredentials, Depends(require_bearer(SERVICE_BEARER))
]

type ErasureCreds = Annotated[
    HTTPAuthorizationCredentials, Depends(require_bearer(ERASURE_BEARER))
]


def _verify_token(
    creds: HTTPAuthorizationCredentials,
    policy: TokenPolicy,
    key: EllipticCurvePublicKey,
    max_lifetime: timedelta | None = None,
) -> Claims:
    try:
        claims = verify_token(
            creds.credentials,
            key,
            audience=policy.audience_key,
            issuer=settings.issuer,
            typ=policy.typ,
            max_lifetime=max_lifetime,
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="invalid_token",
            headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
        ) from exc
    return claims


@dataclass(frozen=True, slots=True)
class Caller:
    user_id: uuid.UUID
    exp: datetime


async def current_caller(request: Request, creds: UserCreds) -> Caller:
    claims = _verify_token(
        creds,
        settings.user_token,
        app_state(request).user_key,
        USER_TOKEN_MAX_LIFETIME,
    )
    try:
        return Caller(
            user_id=uuid.UUID(claims["sub"]),
            exp=datetime.fromtimestamp(claims["exp"], tz=UTC),
        )
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail="invalid_token",
            headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
        ) from exc


async def current_service(request: Request, creds: ServiceCreds) -> str:
    claims = _verify_token(
        creds, settings.service_token, app_state(request).service_key
    )
    return claims["sub"]


async def current_erasure_caller(request: Request, creds: ErasureCreds) -> str:
    claims = _verify_token(
        creds, settings.erasure_token, app_state(request).erasure_key
    )
    return claims["sub"]


CurrentUserDep = Annotated[Caller, Depends(current_caller)]
ErasureCallerDep = Annotated[str, Depends(current_erasure_caller)]
