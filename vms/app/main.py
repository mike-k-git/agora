import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ec import (
    SECP256R1,
    EllipticCurvePublicKey,
)
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from fastapi import FastAPI, HTTPException, status
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.chain import connect, verify, writer_address
from app.config import settings
from app.deps import AppState, SessionDep, set_app_state
from app.routers import erasure, motion


def load_es256_public_key(path: Path) -> EllipticCurvePublicKey:
    key = load_pem_public_key(path.read_bytes())
    if not isinstance(key, EllipticCurvePublicKey):
        raise ValueError(f"{path} is not an EC public key")
    if not isinstance(key.curve, SECP256R1):
        raise ValueError(f"{path} curve is {key.curve.name}, ES256 requires SECP256R1")
    return key


@asynccontextmanager
async def lifespan(app: FastAPI):
    w3, contract = connect(
        settings.rpc_url,
        settings.anchor_contract_address,
        Path(__file__).parent / "Anchors.abi.json",
    )

    await verify(
        w3,
        contract,
        settings.chain_id,
        writer_address(settings.anchor_wallet_private_key),
    )

    user_key = load_es256_public_key(settings.user_token.public_key_file)

    service_key = load_es256_public_key(settings.service_token.public_key_file)

    erasure_key = load_es256_public_key(settings.erasure_token.public_key_file)
    nonce_lock = asyncio.Lock()

    set_app_state(
        app,
        AppState(
            w3=w3,
            contract=contract,
            user_key=user_key,
            service_key=service_key,
            erasure_key=erasure_key,
            nonce_lock=nonce_lock,
        ),
    )
    try:
        yield
    finally:
        await w3.provider.disconnect()


DESCRIPTION = """
Cryptographically verifiable voting for condominium and HOA governance.

Core hands this service a motion and a frozen roster. The service commits the
roster to a Merkle root and anchors it on-chain, accepts ballots, seals them
into a second anchored root, and computes the outcome per unit. Receipts and
the published roster can be checked against the anchored roots without trusting
this service's own answers.

**Trust boundary.** Authentication is ES256 verify-only. This service holds
Core's public keys and cannot mint tokens. It owns no identity and no
eligibility rules: it trusts the roster it is given, and it counts votes per
*unit*, not per person.
"""

app = FastAPI(
    title="VMS",
    summary="The voting engine microservice",
    description=DESCRIPTION,
    version="0.3.0",
    lifespan=lifespan,
)

def create_app(*, openapi_enabled: bool) -> FastAPI:
    app = FastAPI(
        title="VMS",
        summary="The voting engine microservice",
        description=DESCRIPTION,
        version="0.2.0",
        lifespan=lifespan,
        openapi_url="/openapi.json" if openapi_enabled else None,
    )
    return app


app = create_app(openapi_enabled=settings.openapi_enabled)

app.include_router(motion.router)
app.include_router(erasure.router)


@app.get("/health")
async def health(session: SessionDep) -> dict[str, str]:
    try:
        _ = await session.execute(text("SELECT 1"))
    except (DBAPIError, OSError) as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="vms-db unreachable"
        ) from exc
    return {"status": "ok"}
