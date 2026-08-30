import asyncio
import uuid
from collections.abc import Awaitable, Callable
from copy import deepcopy

import pytest
from eth_typing import Address, BlockIdentifier, ChecksumAddress
from httpx import AsyncClient
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.types import ENS, Nonce

from app.models import QuorumBasis
from tests.auth_helpers import bearer, service_token
from tests.payloads import MotionPayload

CountNonce = Callable[
    [Address | ChecksumAddress | ENS, BlockIdentifier | None], Awaitable[Nonce]
]


async def test_concurrent_anchors_do_not_share_a_nonce(
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
    client: AsyncClient,
):
    real_count: CountNonce = chain.eth.get_transaction_count

    async def slow_count(
        account: Address | ChecksumAddress | ENS,
        block_identifier: BlockIdentifier | None = None,
    ):
        nonce = await real_count(account, block_identifier)
        await asyncio.sleep(0.2)
        return nonce

    stub: CountNonce = slow_count
    monkeypatch.setattr(chain.eth, "get_transaction_count", stub)

    motion_id = uuid.uuid4()
    motion_id2 = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload: MotionPayload = {
        "id": f"{motion_id!s}",
        "quorum_basis": QuorumBasis.headcount,
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": "2.5",
            },
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": "1.0000",
            },
        ],
    }
    payload2 = deepcopy(payload)
    payload2["id"] = f"{motion_id2!s}"

    r1, r2 = await asyncio.gather(
        client.post("/motions/open", json=payload, headers=bearer(service_token())),
        client.post("/motions/open", json=payload2, headers=bearer(service_token())),
    )

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r1.json()["tx_hash"] != r2.json()["tx_hash"]
