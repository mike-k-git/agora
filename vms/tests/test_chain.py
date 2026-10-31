import uuid
from typing import cast

import pytest
from fastapi import status
from httpx import AsyncClient
from web3 import AsyncWeb3
from web3.contract import AsyncContract
from web3.providers import AsyncHTTPProvider
from web3.types import RPCEndpoint

from app import chain as real_chain
from tests.auth_helpers import bearer, service_token
from tests.payloads import open_motion_payload


async def _open(client: AsyncClient) -> uuid.UUID:
    motion_id = uuid.uuid4()
    payload = open_motion_payload(
        motion_id,
        users=(uuid.uuid4(), uuid.uuid4()),
        units=(uuid.uuid4(), uuid.uuid4()),
    )
    r = await client.post(
        "/motions/open",
        json=payload,
        headers=bearer(service_token()),
    )
    assert r.status_code == status.HTTP_200_OK
    return motion_id


async def _anchored_block(
    contract: AsyncContract, motion_id: uuid.UUID, kind: real_chain.Kind
) -> int:
    logs = await real_chain.committed_logs(contract, motion_id, kind=kind)
    assert len(logs) == 1
    return logs[0]["blockNumber"]


async def test_the_slot_read_equals_the_contract_read(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = await _open(client)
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
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = await _open(client)
    head = await chain.eth.get_block_number()
    assert await real_chain.first_block_with(
        chain, contract, motion_id, real_chain.Kind.ROSTER_ROOT, 0, head
    ) == await _anchored_block(contract, motion_id, real_chain.Kind.ROSTER_ROOT)
    assert await real_chain.read_commitment(
        chain, contract, motion_id, real_chain.Kind.ROSTER_ROOT, 0
    ) == bytes(32)


async def test_the_search_finds_a_write_at_the_lower_bound(
    client: AsyncClient,
    chain: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
):
    motion_id = await _open(client)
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
