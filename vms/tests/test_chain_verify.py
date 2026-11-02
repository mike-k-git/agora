import json
from pathlib import Path
from typing import NoReturn, cast

import pytest
from eth_typing import ABI, Address, BlockIdentifier, ChecksumAddress
from hexbytes import HexBytes
from web3 import AsyncWeb3, Web3
from web3.contract import AsyncContract
from web3.exceptions import Web3RPCError
from web3.providers import AsyncHTTPProvider
from web3.types import ENS, RPCEndpoint, RPCResponse

from app import main as app_main
from app.chain import ChainVerificationError, connect, verify, writer_address
from app.config import settings

ABI_PATH = Path(app_main.__file__).parent / "Anchors.abi.json"
ABI_CODE = cast(ABI, json.loads(ABI_PATH.read_text())["abi"])
WRITER = writer_address(settings.anchor_wallet_private_key)
OTHER_WRITER = Web3.to_checksum_address("0x70997970C51812dc3A010C7d01b50e0d17dc79C8")
UNDEPLOYED = Web3.to_checksum_address("0x000000000000000000000000000000000000dEaD")


def _contract(
    w3: AsyncWeb3[AsyncHTTPProvider], address: ChecksumAddress
) -> AsyncContract:
    return w3.eth.contract(address=address, abi=ABI_CODE)


async def test_wrong_chain_id(chain: AsyncWeb3[AsyncHTTPProvider]):
    with pytest.raises(ChainVerificationError, match="expected 999"):
        await verify(
            chain,
            _contract(chain, settings.anchor_contract_address),
            999,
            WRITER,
            settings.anchor_deploy_block,
        )


async def test_empty_code(chain: AsyncWeb3[AsyncHTTPProvider]):
    with pytest.raises(ChainVerificationError, match="no contract at"):
        await verify(
            chain,
            _contract(chain, UNDEPLOYED),
            settings.chain_id,
            WRITER,
            settings.anchor_deploy_block,
        )


async def test_wrong_writer(chain: AsyncWeb3[AsyncHTTPProvider]):
    with pytest.raises(ChainVerificationError, match="contract authorizes"):
        await verify(
            chain,
            _contract(
                chain,
                settings.anchor_contract_address,
            ),
            settings.chain_id,
            OTHER_WRITER,
            settings.anchor_deploy_block,
        )


async def test_correct_stack_passes(chain: AsyncWeb3[AsyncHTTPProvider]):
    await verify(
        chain,
        _contract(
            chain,
            settings.anchor_contract_address,
        ),
        settings.chain_id,
        WRITER,
        settings.anchor_deploy_block,
    )


async def test_wrong_chain_id_and_empty_code(chain: AsyncWeb3[AsyncHTTPProvider]):
    with pytest.raises(ChainVerificationError, match="expected 999"):
        await verify(
            chain,
            _contract(chain, UNDEPLOYED),
            999,
            WRITER,
            settings.anchor_deploy_block,
        )


async def test_lifespan_wires_verify_and_fails_closed(monkeypatch: pytest.MonkeyPatch):
    calls: list[int] = []

    async def fake_verify(*args: object, **kwargs: object) -> NoReturn:
        _ = args
        _ = kwargs
        calls.append(1)
        raise ChainVerificationError("fake_verify raises")

    monkeypatch.setattr(app_main, "verify", fake_verify)

    with pytest.raises(ChainVerificationError, match="fake_verify raises"):
        async with app_main.lifespan(app_main.app):
            pass

    assert calls == [1]


async def test_verify_redacts_endpoint_on_unreachable_rpc(
    monkeypatch: pytest.MonkeyPatch,
):
    w3, contract = connect(
        "https://user:pass@host.example:8545/v1/abc?key=xyz",
        settings.anchor_contract_address,
        ABI_PATH,
    )

    async def fake_is_connected():
        return False

    monkeypatch.setattr(w3, "is_connected", fake_is_connected)

    with pytest.raises(
        ChainVerificationError, match=r"RPC unreachable at https://host\.example:8545$"
    ):
        await verify(
            w3,
            contract,
            settings.chain_id,
            WRITER,
            settings.anchor_deploy_block,
        )


async def test_verify_redacts_endpoint_on_unreachable_v6_rpc(
    monkeypatch: pytest.MonkeyPatch,
):
    w3, contract = connect(
        "https://user:pass@[::1]:8545/v1/abc?key=xyz",
        settings.anchor_contract_address,
        ABI_PATH,
    )

    async def fake_is_connected():
        return False

    monkeypatch.setattr(w3, "is_connected", fake_is_connected)

    with pytest.raises(
        ChainVerificationError, match=r"RPC unreachable at https://\[::1\]:8545$"
    ):
        await verify(
            w3,
            contract,
            settings.chain_id,
            WRITER,
            settings.anchor_deploy_block,
        )


async def test_one_call_sends_one_request(
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
):
    await chain.provider.disconnect()
    methods: list[str] = []
    w3, contract = connect(
        settings.rpc_url,
        settings.anchor_contract_address,
        Path(app_main.__file__).parent / "Anchors.abi.json",
    )
    original = chain.provider.make_request

    async def spy(method: RPCEndpoint, params: object) -> RPCResponse:
        methods.append(method)
        return await original(method, params)

    monkeypatch.setattr(w3.provider, "make_request", spy)
    await contract.functions.writer().call()
    assert methods == ["eth_call"]


async def test_a_node_without_the_deploy_block_state(
    chain: AsyncWeb3[AsyncHTTPProvider],
    monkeypatch: pytest.MonkeyPatch,
    contract: AsyncContract,
):
    real_get_code = chain.eth.get_code

    async def old_state_lost(
        account: Address | ChecksumAddress | ENS,
        block_identifier: BlockIdentifier | None = None,
    ) -> HexBytes:
        if block_identifier is None or block_identifier == "latest":
            return await real_get_code(account, block_identifier)
        raise Web3RPCError("BlockOutOfRangeError")

    monkeypatch.setattr(chain.eth, "get_code", old_state_lost)
    with pytest.raises(ChainVerificationError, match="no state at block 7"):
        _ = await verify(chain, contract, settings.chain_id, WRITER, 7)
