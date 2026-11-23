import asyncio
import logging
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import override

from cryptography.hazmat.primitives.asymmetric.ec import (
    SECP256R1,
    EllipticCurvePublicKey,
)
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from fastapi import FastAPI, HTTPException, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.ballot import (
    BallotError,
    MotionNotOpen,
    NotOnRoster,
    TokenExpired,
    UnitNotHeld,
)
from app.chain import connect, verify, writer_address
from app.config import settings
from app.deps import CHALLENGE_INVALID_TOKEN, AppState, SessionDep, set_app_state
from app.lifecycle import (
    AnchorError,
    CancelledDuringAnchoring,
    ChainUnavailable,
    CommitmentMismatch,
    Incomplete,
    InsufficientFunds,
    LogMissing,
    NotAnchored,
    ProofRowMismatch,
    ProofRowMissing,
    Reverted,
    WrongChain,
)
from app.proof import ProofError, RosterDiverged, RosterNotAnchored
from app.queries import LockUnavailable
from app.routers import erasure, motion, subjects


class RedactSubject(logging.Filter):
    @override
    def filter(self, record: logging.LogRecord) -> bool:
        if (
            isinstance(record.args, tuple)
            and len(record.args) == 5
            and isinstance(record.args[2], str)
        ):
            args = list(record.args)
            args[2] = re.sub(
                r"(/internal/v1/subjects/)[^/?]+", r"\1<redacted>", record.args[2]
            )
            record.args = tuple(args)
        return True


logging.getLogger("uvicorn.access").addFilter(RedactSubject())


def load_es256_public_key(path: Path) -> EllipticCurvePublicKey:
    key = load_pem_public_key(path.read_bytes())
    if not isinstance(key, EllipticCurvePublicKey):
        raise ValueError(f"{path} is not an EC public key")
    if not isinstance(key.curve, SECP256R1):
        raise ValueError(f"{path} curve is {key.curve.name}, ES256 requires SECP256R1")
    return key


def guard_against_same_key(
    erasure_key: EllipticCurvePublicKey, service_key: EllipticCurvePublicKey
) -> None:
    if erasure_key.public_numbers() == service_key.public_numbers():
        raise RuntimeError(
            "ERASURE_TOKEN__PUBLIC_KEY_FILE and SERVICE_TOKEN__PUBLIC_KEY_FILE "
            + "must be different"
        )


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
        settings.anchor_deploy_block,
    )

    user_key = load_es256_public_key(settings.user_token.public_key_file)
    service_key = load_es256_public_key(settings.service_token.public_key_file)
    erasure_key = load_es256_public_key(settings.erasure_token.public_key_file)

    guard_against_same_key(erasure_key, service_key)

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

Core gives this service a motion and a frozen roster. The service commits
the roster to a Merkle root and anchors that root on chain. It then accepts
ballots, seals them into a decision digest, and computes the outcome for each
unit. A caller can check a receipt and the published roster against the
anchored commitments. Such a check needs no trust in the answers of this
service.

**Trust boundary.** The authentication is ES256 and verify-only. This
service holds the public keys of Core, and it cannot mint a token. It owns
no identity and no eligibility rule. It trusts the roster that it is given.
It counts a vote for each *unit*, and not for each person.
"""


def create_app(*, openapi_enabled: bool) -> FastAPI:
    app = FastAPI(
        title="VMS",
        summary="The voting engine microservice",
        description=DESCRIPTION,
        version="0.5.0",
        lifespan=lifespan,
        openapi_url="/openapi.json" if openapi_enabled else None,
    )
    return app


app = create_app(openapi_enabled=settings.openapi_enabled)

app.include_router(motion.router)
app.include_router(erasure.router)
app.include_router(subjects.router)


@app.exception_handler(ProofError)
async def proof_error(_request: Request, exc: ProofError) -> JSONResponse:
    match exc:
        case RosterNotAnchored() | RosterDiverged():
            code = status.HTTP_409_CONFLICT
        case _:
            code = status.HTTP_500_INTERNAL_SERVER_ERROR

    return JSONResponse({"detail": exc.detail}, status_code=code)


@app.exception_handler(BallotError)
async def ballot_error(_request: Request, exc: BallotError) -> JSONResponse:
    match exc:
        case UnitNotHeld():
            return JSONResponse(
                {"detail": "voter is not authorized for this unit"},
                status.HTTP_403_FORBIDDEN,
            )
        case TokenExpired():
            return JSONResponse(
                {"detail": "invalid_token"},
                status.HTTP_401_UNAUTHORIZED,
                headers={"WWW-Authenticate": CHALLENGE_INVALID_TOKEN},
            )
        case MotionNotOpen():
            return JSONResponse(
                {"detail": "motion is not open"},
                status.HTTP_409_CONFLICT,
            )
        case NotOnRoster():
            return JSONResponse(
                {"detail": "voter is not authorized"}, status.HTTP_403_FORBIDDEN
            )
        case _:
            raise exc


@app.exception_handler(AnchorError)
async def anchor_error(_request: Request, exc: AnchorError) -> JSONResponse:
    match exc:
        case CommitmentMismatch():
            return JSONResponse(
                {"detail": "local commitment does not match on-chain commitment"},
                status.HTTP_409_CONFLICT,
            )
        case LogMissing():
            return JSONResponse(
                {
                    "detail": "local commitment matches on-chain commitment but no "
                    + "Committed log found"
                },
                status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        case NotAnchored():
            return JSONResponse(
                {"detail": "motion is cancelled"}, status.HTTP_409_CONFLICT
            )
        case Reverted():
            return JSONResponse(
                {"detail": "anchor transaction reverted"},
                status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        case WrongChain():
            return JSONResponse(
                {"detail": "anchor node is on another chain"},
                status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        case InsufficientFunds(status=s):
            return JSONResponse(
                {
                    "detail": "anchor wallet has insufficient funds, "
                    + f"motion is in '{s.value}'"
                },
                status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        case Incomplete(status=s):
            return JSONResponse(
                {
                    "detail": "anchoring did not complete, "
                    + f"motion is in '{s.value}'"
                },
                status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        case ChainUnavailable():
            return JSONResponse(
                {"detail": "chain_unavailable"},
                status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        case ProofRowMissing():
            return JSONResponse(
                {"detail": "proof row conflict but no row found"},
                status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        case ProofRowMismatch():
            return JSONResponse(
                {
                    "detail": "motion already has a proof row with a different "
                    + "commitment"
                },
                status.HTTP_409_CONFLICT,
            )
        case CancelledDuringAnchoring():
            return JSONResponse(
                {"detail": "motion was cancelled during anchoring"},
                status.HTTP_409_CONFLICT,
            )
        case _:
            raise exc


@app.exception_handler(LockUnavailable)
async def lock_unavailable(_request: Request, _exc: LockUnavailable) -> JSONResponse:
    return JSONResponse(
        {"detail": "lock is not available"}, status.HTTP_503_SERVICE_UNAVAILABLE
    )


@app.get("/health")
async def health(session: SessionDep) -> dict[str, str]:
    try:
        _ = await session.execute(text("SELECT 1"))
    except (DBAPIError, OSError) as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="vms-db unreachable"
        ) from exc
    return {"status": "ok"}
