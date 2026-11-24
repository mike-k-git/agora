import asyncio
import uuid
from collections.abc import Awaitable, Callable

import pytest
from eth_typing import Address, BlockIdentifier, ChecksumAddress
from web3 import AsyncHTTPProvider, AsyncWeb3
from web3.types import ENS, Nonce

from tests.driver import Driver, pair_roster

CountNonce = Callable[
    [Address | ChecksumAddress | ENS, BlockIdentifier | None], Awaitable[Nonce]
]


async def test_concurrent_anchors_do_not_share_a_nonce(
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
    api: Driver,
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
    motion_id, motion_id2 = uuid.uuid4(), uuid.uuid4()
    unit_id, unit_id2 = uuid.uuid4(), uuid.uuid4()
    roster = pair_roster(users=(uuid.uuid4(), uuid.uuid4()), units=(unit_id, unit_id2))
    r1, r2 = await asyncio.gather(
        api.open(motion_id, roster=roster), api.open(motion_id2, roster=roster)
    )
    assert r1.json()["tx_hash"] != r2.json()["tx_hash"]
