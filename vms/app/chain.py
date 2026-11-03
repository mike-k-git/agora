"""Connects to the chain, verifies the deployment at startup, and anchors.

The wallet nonce is a shared local resource. An in-memory lock therefore
serializes access to it. The lock covers the nonce read through the broadcast.
The receipt wait runs outside the lock.

This service assumes one instance for each wallet. It does not coordinate
instances. Each instance must use its own wallet. Separate wallets have
independent nonce sequences.

`verify` runs at startup. It checks the chain id first, the deployed code
second, the state at the deploy block third, and `writer()` fourth. A wrong
chain explains an empty address. A call to `writer()` against an address
with no code raises a web3 error, and that error names two possible causes
at once. The search for a lost anchor reads the storage at past blocks, so
a node without the state of the deploy block stops the startup.

This module classifies a failure and never retries it. `commit` raises
`InsufficientFundsError` when the node reports insufficient funds. `commit`
raises `AnchorRevertedError` on a status-0 receipt. `commit` raises
`WrongChainError` when a broadcast fails on a node of another chain.
The caller picks the status code. This module stores no attempt count,
no backoff and no nonce.
"""

import asyncio
import enum
import json
import logging
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, cast, override
from urllib.parse import urlsplit, urlunsplit

import aiohttp
from eth_account.datastructures import SignedTransaction
from eth_account.signers.local import LocalAccount
from eth_typing import ABI, URI, BlockIdentifier, BlockNumber, ChecksumAddress
from web3 import Account, AsyncWeb3, Web3
from web3.contract import AsyncContract
from web3.exceptions import Web3RPCError
from web3.providers import AsyncHTTPProvider
from web3.types import EventData, TxReceipt

from app.config import (
    ANCHOR_READ_TIMEOUT_SECONDS,
    FINALITY_POLL_SECONDS,
    FINALITY_TIMEOUT_SECONDS,
    RECEIPT_TIMEOUT_SECONDS,
)

logger = logging.getLogger(__name__)

CHAINS_WITHOUT_FINALITY = {31337}
RPC_FAILURES = (aiohttp.ClientError, TimeoutError)


class Kind(enum.IntEnum):
    ROSTER_ROOT = 0
    SEALED_ROOT = 1


class ChainVerificationError(RuntimeError): ...


class AnchorRevertedError(RuntimeError): ...


class InsufficientFundsError(RuntimeError): ...


class ChainUnavailableError(RuntimeError): ...


class WrongChainError(RuntimeError): ...


class Chain(Protocol):
    async def slot(
        self, motion_id: uuid.UUID, kind: Kind
    ) -> tuple[BlockNumber, bytes]: ...
    async def anchor_tx(
        self, motion_id: uuid.UUID, kind: Kind, head: BlockNumber
    ) -> str | None: ...
    async def commit(self, motion_id: uuid.UUID, kind: Kind, value: bytes) -> str: ...
    async def is_final(
        self, motion_id: uuid.UUID, kind: Kind, value: bytes
    ) -> bool: ...


@dataclass(frozen=True, slots=True)
class Web3Chain(Chain):
    w3: AsyncWeb3[AsyncHTTPProvider]
    contract: AsyncContract
    private_key: str
    chain_id: int
    deploy_block: int
    nonce_lock: asyncio.Lock

    @override
    async def slot(self, motion_id: uuid.UUID, kind: Kind) -> tuple[BlockNumber, bytes]:
        try:
            head = await self.w3.eth.get_block_number()
            value = cast(
                bytes,
                await self.contract.functions.commitments(
                    to_subject_id(motion_id), kind
                ).call(block_identifier=head),
            )
        except (*RPC_FAILURES, Web3RPCError) as exc:
            raise ChainUnavailableError("anchor read failed") from exc
        return head, value

    @override
    async def anchor_tx(
        self, motion_id: uuid.UUID, kind: Kind, head: BlockNumber
    ) -> str | None:
        try:
            block = await first_block_with(
                self.w3, self.contract, motion_id, kind, self.deploy_block, head
            )
            logs = await committed_logs(
                self.contract, motion_id, from_block=block, to_block=block
            )
        except (*RPC_FAILURES, Web3RPCError) as exc:
            raise ChainUnavailableError("anchor read failed") from exc
        anchored = [log for log in logs if log["args"]["kind"] == kind]
        return anchored[-1]["transactionHash"].hex() if anchored else None

    @override
    async def commit(self, motion_id: uuid.UUID, kind: Kind, value: bytes) -> str:
        receipt = await commit(
            self.w3,
            self.contract,
            motion_id,
            kind,
            value,
            self.private_key,
            self.chain_id,
            nonce_lock=self.nonce_lock,
        )
        return receipt["transactionHash"].hex()

    @override
    async def is_final(self, motion_id: uuid.UUID, kind: Kind, value: bytes) -> bool:
        if self.chain_id in CHAINS_WITHOUT_FINALITY:
            return True
        return await wait_until_final(self.contract, motion_id, kind, value)


async def read_chain_id(w3: AsyncWeb3[AsyncHTTPProvider]) -> int:
    return await w3.eth.chain_id


def writer_address(private_key: str) -> ChecksumAddress:
    return cast(LocalAccount, Account.from_key(private_key)).address


def to_subject_id(motion_id: uuid.UUID) -> bytes:
    return motion_id.bytes.ljust(32, b"\x00")


async def wait_until_final(
    contract: AsyncContract, motion_id: uuid.UUID, kind: Kind, commitment: bytes
) -> bool:
    limit = asyncio.timeout(FINALITY_TIMEOUT_SECONDS)
    try:
        async with limit:
            while True:
                slot = cast(
                    bytes,
                    await contract.functions.commitments(
                        to_subject_id(motion_id), kind
                    ).call(block_identifier="finalized"),
                )
                if slot == commitment:
                    return True
                await asyncio.sleep(FINALITY_POLL_SECONDS)
    except RPC_FAILURES as exc:
        if limit.expired():
            logger.warning(
                "anchor of motion %s not final after %d s",
                motion_id,
                FINALITY_TIMEOUT_SECONDS,
            )
            return False

        raise ChainUnavailableError("finality read failed") from exc


async def committed_logs(
    contract: AsyncContract,
    motion_id: uuid.UUID,
    *,
    kind: Kind | None = None,
    from_block: BlockIdentifier = 0,
    to_block: BlockIdentifier = "latest",
) -> list[EventData]:
    argument_filters: dict[str, Kind | bytes] = {"subjectId": to_subject_id(motion_id)}
    if kind is not None:
        argument_filters["kind"] = kind
    return cast(
        list[EventData],
        await contract.events.Committed().get_logs(
            from_block=from_block, to_block=to_block, argument_filters=argument_filters
        ),
    )


def _redact_rpc_endpoint(uri: URI | None) -> str:
    if uri is None:
        return "an unconfigured endpoint"
    parts = urlsplit(uri)
    hostname = parts.hostname or ""
    if ":" in hostname:
        hostname = f"[{hostname}]"
    if parts.port is not None:
        hostname += f":{parts.port}"
    return urlunsplit((parts.scheme, hostname, "", "", ""))


async def verify(
    w3: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    expected_chain_id: int,
    expected_writer: ChecksumAddress,
    deploy_block: int,
) -> None:
    if not await w3.is_connected():
        raise ChainVerificationError(
            f"RPC unreachable at {_redact_rpc_endpoint(w3.provider.endpoint_uri)}"
        )
    chain_id = await w3.eth.chain_id
    if chain_id != expected_chain_id:
        raise ChainVerificationError(
            f"connected to chain {chain_id}, expected {expected_chain_id}"
        )
    if await w3.eth.get_code(contract.address) == b"":
        raise ChainVerificationError(
            f"no contract at {contract.address} on chain {expected_chain_id}"
        )
    try:
        _ = await w3.eth.get_code(contract.address, block_identifier=deploy_block)
    except Web3RPCError as exc:
        raise ChainVerificationError(
            f"the node has no state at block {deploy_block} (ANCHOR_DEPLOY_BLOCK)"
        ) from exc
    writer = cast(ChecksumAddress, await contract.functions.writer().call())
    if writer != expected_writer:
        raise ChainVerificationError(
            f"contract authorizes {writer}, this service signs as {expected_writer}"
        )


class Commit(Protocol):
    async def __call__(
        self,
        w3: AsyncWeb3[AsyncHTTPProvider],
        contract: AsyncContract,
        motion_id: uuid.UUID,
        kind: Kind,
        value: bytes,
        private_key: str,
        chain_id: int,
        /,
        *,
        nonce_lock: asyncio.Lock,
    ) -> TxReceipt: ...


async def commit(
    w3: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    motion_id: uuid.UUID,
    kind: Kind,
    commitment: bytes,
    private_key: str,
    chain_id: int,
    *,
    nonce_lock: asyncio.Lock,
) -> TxReceipt:
    writer = writer_address(private_key)
    subject_id = to_subject_id(motion_id)
    try:
        async with nonce_lock:
            tx = await contract.functions.commit(
                subject_id, kind, commitment
            ).build_transaction(
                {
                    "from": writer,
                    "nonce": await w3.eth.get_transaction_count(writer, "pending"),
                    "chainId": chain_id,
                }
            )
            signed = cast(SignedTransaction, Account.sign_transaction(tx, private_key))
            tx_hash = await w3.eth.send_raw_transaction(signed.raw_transaction)
    except Exception as exc:
        if "insufficient funds" in str(exc).lower():
            raise InsufficientFundsError(
                "anchor wallet has insufficient funds"
            ) from exc
        if isinstance(exc, RPC_FAILURES):
            raise
        node_id = await read_chain_id(w3)
        if node_id != chain_id:
            raise WrongChainError(
                f"node is on chain {node_id}, CHAIN_ID is {chain_id}"
            ) from exc
        raise
    receipt = await w3.eth.wait_for_transaction_receipt(
        tx_hash, timeout=RECEIPT_TIMEOUT_SECONDS
    )
    if receipt["status"] != 1:
        raise AnchorRevertedError(
            f"anchor tx reverted: {receipt['transactionHash'].hex()}"
        )
    on_chain_commitment = cast(
        bytes, await contract.functions.commitments(subject_id, kind).call()
    )
    if on_chain_commitment != commitment:
        raise RuntimeError(
            f"could not verify anchoring, commitment: {commitment.hex()}, "
            + f"on-chain: {on_chain_commitment.hex()}"
        )
    return receipt


def connect(
    rpc_url: str, contract_address: ChecksumAddress, abi_path: Path
) -> tuple[AsyncWeb3[AsyncHTTPProvider], AsyncContract]:
    w3 = AsyncWeb3(
        AsyncWeb3.AsyncHTTPProvider(
            rpc_url,
            exception_retry_configuration=None,
            request_kwargs={
                "timeout": aiohttp.ClientTimeout(total=ANCHOR_READ_TIMEOUT_SECONDS)
            },
        )
    )
    w3.middleware_onion.remove("validation")
    abi = cast(ABI, json.loads(abi_path.read_text())["abi"])
    contract = w3.eth.contract(address=contract_address, abi=abi)
    return w3, contract


async def read_roster_anchor(contract: AsyncContract, motion_id: uuid.UUID) -> bytes:
    try:
        return cast(
            bytes,
            await contract.functions.commitments(
                to_subject_id(motion_id), Kind.ROSTER_ROOT
            ).call(),
        )
    except RPC_FAILURES as exc:
        raise ChainUnavailableError("roster anchor unreadable") from exc


# `forge inspect Anchors storageLayout` puts `commitments` at this slot.
# A state variable added before it in Anchors.sol moves it.
COMMITMENTS_SLOT = 0


def slot_of(subject_id: bytes, kind: Kind) -> int:
    inner = Web3.keccak(subject_id + (COMMITMENTS_SLOT).to_bytes(32, "big"))
    slot = Web3.keccak(int(kind).to_bytes(32, "big") + inner)
    return int.from_bytes(slot, "big")


async def read_commitment(
    w3: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    motion_id: uuid.UUID,
    kind: Kind,
    block: int,
) -> bytes:
    position = slot_of(to_subject_id(motion_id), kind)
    return await w3.eth.get_storage_at(contract.address, position, block)


async def first_block_with(
    w3: AsyncWeb3[AsyncHTTPProvider],
    contract: AsyncContract,
    motion_id: uuid.UUID,
    kind: Kind,
    low: int,
    high: int,
) -> int:
    if low > high:
        raise ChainUnavailableError(f"empty search range {low}...{high}")
    while low < high:
        mid = (low + high) // 2
        try:
            slot = await read_commitment(w3, contract, motion_id, kind, mid)
        except Exception:
            logger.exception(
                "storage read failed read for motion %s at block %d", motion_id, mid
            )
            raise
        if slot != bytes(32):
            high = mid
        else:
            low = mid + 1
    return low


# Fails when Commit and commit drift apart.
# A stub in tests/ replaces one with the other.
_: Commit = commit
