import json
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from web3 import AsyncWeb3, Web3

from app.config import settings
from app.routers import motion


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.w3 = AsyncWeb3(AsyncWeb3.AsyncHTTPProvider(settings.rpc_url))

    abi = json.loads((Path(__file__).parent / "Anchors.abi.json").read_text())["abi"]

    app.state.contract = app.state.w3.eth.contract(
        address=Web3.to_checksum_address(settings.anchor_contract_address),
        abi=abi,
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
