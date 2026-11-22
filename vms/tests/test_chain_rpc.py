import asyncio
import socket
import time
import uuid
from collections.abc import AsyncGenerator, Iterator
from contextlib import asynccontextmanager
from functools import partial
from pathlib import Path
from typing import cast

import aiohttp
import pytest
import pytest_asyncio
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider

from app import main as app_main
from app.chain import (
    ChainUnavailableError,
    Kind,
    connect,
    failure_category,
    wait_until_final,
)
from app.config import ANCHOR_READ_TIMEOUT_SECONDS, settings
from app.deps import get_chain


@pytest.fixture
def silent_url() -> Iterator[str]:
    with socket.create_server(("127.0.0.1", 0)) as s:
        yield f"http://127.0.0.1:{cast(int, s.getsockname()[1])}"


@asynccontextmanager
async def provider_of(
    url: str,
) -> AsyncGenerator[tuple[AsyncWeb3[AsyncHTTPProvider], AsyncContract]]:
    w3, contract = connect(
        url,
        settings.anchor_contract_address,
        Path(app_main.__file__).parent / "Anchors.abi.json",
    )
    try:
        yield w3, contract
    finally:
        await w3.provider.disconnect()


BAD_GATEWAY_ANSWER = (
    b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
)


async def unavailable(
    requests: list[bytes], reader: asyncio.StreamReader, writer: asyncio.StreamWriter
) -> None:
    r = await reader.readuntil(b"\r\n\r\n")
    requests.append(r)
    writer.write(BAD_GATEWAY_ANSWER)
    await writer.drain()
    writer.close()


@pytest_asyncio.fixture
async def bad_gateway() -> AsyncGenerator[tuple[str, list[bytes]]]:
    requests: list[bytes] = []
    handler = partial(unavailable, requests)
    server = await asyncio.start_server(handler, "127.0.0.1", 0)
    port = cast(int, server.sockets[0].getsockname()[1])
    async with server:
        yield f"http://127.0.0.1:{port}", requests


async def test_a_node_that_does_not_answer_ends_the_call_within_the_bound(
    silent_url: str,
) -> None:
    async with provider_of(silent_url) as (w3, contract):
        start = time.monotonic()
        with pytest.raises(ChainUnavailableError) as failure:
            _ = await asyncio.wait_for(
                get_chain(w3, contract, asyncio.Lock()).slot(
                    uuid.uuid4(), Kind.ROSTER_ROOT
                ),
                10,
            )
        elapsed = time.monotonic() - start
        assert elapsed < ANCHOR_READ_TIMEOUT_SECONDS + 1.0
        assert failure_category(failure.value) == "timeout"


async def test_a_failed_call_goes_to_the_node_once(
    bad_gateway: tuple[str, list[bytes]],
) -> None:
    rpc_url, requests = bad_gateway
    async with provider_of(rpc_url) as (w3, contract):
        with pytest.raises(ChainUnavailableError) as failure:
            _ = await get_chain(w3, contract, asyncio.Lock()).slot(
                uuid.uuid4(), Kind.ROSTER_ROOT
            )
        assert failure_category(failure.value) == "http_error"
        assert len(requests) == 1


async def test_a_json_rpc_error_on_the_slot_read(rpc_error_url: str):
    async with provider_of(rpc_error_url) as (w3, contract):
        anchors = get_chain(w3, contract, asyncio.Lock())
        with pytest.raises(ChainUnavailableError) as failure:
            _ = await anchors.slot(uuid.uuid4(), Kind.SEALED_ROOT)
        assert failure_category(failure.value) == "rpc_error"


async def test_a_json_rpc_error_on_the_finality_read(rpc_error_url: str):
    async with provider_of(rpc_error_url) as (_, contract):
        with pytest.raises(ChainUnavailableError):
            _ = await wait_until_final(
                contract, uuid.uuid4(), Kind.SEALED_ROOT, bytes(32)
            )


async def test_a_closed_port_on_the_slot_read(dead_url: str):
    async with provider_of(dead_url) as (w3, contract):
        with pytest.raises(ChainUnavailableError) as failure:
            _ = await get_chain(w3, contract, asyncio.Lock()).slot(
                uuid.uuid4(), Kind.ROSTER_ROOT
            )
    assert failure_category(failure.value) == "connection_error"


@pytest.mark.parametrize(
    ("exc", "category"),
    [
        (ValueError("x"), "ValueError"),
        (ChainUnavailableError("x"), "ChainUnavailableError"),
        (aiohttp.ServerTimeoutError(""), "timeout"),
    ],
    ids=["other_class", "no_cause", "both_classes"],
)
def test_failure_category_without_a_chain_cause(exc: Exception, category: str) -> None:
    assert failure_category(exc) == category
