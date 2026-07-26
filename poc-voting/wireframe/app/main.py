import json
from contextlib import asynccontextmanager
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ec import (
    SECP256R1,
    EllipticCurvePublicKey,
)
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from fastapi import FastAPI
from web3 import AsyncWeb3, Web3

from app.config import settings
from app.routers import motion


def load_es256_public_key(path: Path) -> EllipticCurvePublicKey:
    key = load_pem_public_key(path.read_bytes())
    if not isinstance(key, EllipticCurvePublicKey):
        raise ValueError(f"{path} is not an EC public key")
    if not isinstance(key.curve, SECP256R1):
        raise ValueError(f"{path} curve is {key.curve.name}, ES256 requires SECP256R1")
    return key


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.w3 = AsyncWeb3(AsyncWeb3.AsyncHTTPProvider(settings.rpc_url))

    abi = json.loads((Path(__file__).parent / "Anchors.abi.json").read_text())["abi"]

    app.state.contract = app.state.w3.eth.contract(
        address=Web3.to_checksum_address(settings.anchor_contract_address),
        abi=abi,
    )

    app.state.user_key = load_es256_public_key(settings.user_token.public_key_file)

    app.state.service_key = load_es256_public_key(
        settings.service_token.public_key_file
    )

    try:
        yield
    finally:
        await app.state.w3.provider.disconnect()


app = FastAPI(title="wireframe", lifespan=lifespan)

app.include_router(motion.router)


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}
