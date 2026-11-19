import uuid
from typing import cast

import pytest
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider
from web3.types import RPCEndpoint

from app import chain as real_chain
from tests.driver import Driver


async def _anchored_block(
    contract: AsyncContract, motion_id: uuid.UUID, kind: real_chain.Kind
) -> int:
    logs = await real_chain.committed_logs(contract, motion_id, kind=kind)
    assert len(logs) == 1
    return logs[0]["blockNumber"]


async def test_the_slot_read_equals_the_contract_read(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    head = await chain.eth.get_block_number()
    value = await real_chain.read_commitment(
        chain, contract, motion_id, real_chain.Kind.ROSTER_ROOT, head
    )
    assert value == cast(
        bytes,
        await contract.functions.commitments(
            real_chain.to_subject_id(motion_id), real_chain.Kind.ROSTER_ROOT
        ).call(block_identifier=head),
    )
    assert value != bytes(32)


async def test_the_search_starts_below_the_contract(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    head = await chain.eth.get_block_number()
    assert await real_chain.first_block_with(
        chain, contract, motion_id, real_chain.Kind.ROSTER_ROOT, 0, head
    ) == await _anchored_block(contract, motion_id, real_chain.Kind.ROSTER_ROOT)
    assert await real_chain.read_commitment(
        chain, contract, motion_id, real_chain.Kind.ROSTER_ROOT, 0
    ) == bytes(32)


async def test_the_search_finds_a_write_at_the_lower_bound(
    api: Driver,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = uuid.uuid4()
    _ = await api.open(motion_id)
    write = await _anchored_block(contract, motion_id, real_chain.Kind.ROSTER_ROOT)
    _ = await chain.provider.make_request(RPCEndpoint("anvil_mine"), [3])
    head = await chain.eth.get_block_number()
    assert (
        await real_chain.first_block_with(
            chain, contract, motion_id, real_chain.Kind.ROSTER_ROOT, write, head
        )
        == write
    )


async def test_the_search_with_low_above_high(
    chain: AsyncWeb3[AsyncHTTPProvider], contract: AsyncContract
):
    head = await chain.eth.get_block_number()
    with pytest.raises(real_chain.ChainUnavailableError):
        _ = await real_chain.first_block_with(
            chain, contract, uuid.uuid4(), real_chain.Kind.ROSTER_ROOT, head + 1, head
        )
