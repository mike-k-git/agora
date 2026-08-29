"""Connects to the chain, verifies the deployment at startup, and anchors.

The wallet nonce is a shared local resource, so an in-memory lock serializes
access to it. The lock covers the nonce read through broadcast. The
receipt wait runs outside it.

This service assumes one instance per wallet. It does not coordinate
instances: each must use its own wallet, and separate wallets have
independent nonce sequences.

`verify` runs at startup and checks chain id, then deployed code, then
`writer()`. A wrong chain explains an empty address, and calling `writer()`
against an address with no code raises a web3 error naming two possible
causes at once.

This module classifies failures and never retries them. `commit` raises
`InsufficientFundsError` when the node reports insufficient funds, and
`AnchorRevertedError` on a status-0 receipt; the caller picks the status
code. No attempt count, backoff or nonce is stored anywhere.
"""

import asyncio
import enum
import json
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import aiohttp
from eth_typing import ChecksumAddress
from web3 import Account, AsyncWeb3
from web3.contract import AsyncContract
from web3.types import TxReceipt

from app.config import RECEIPT_TIMEOUT_SECONDS


class Kind(enum.IntEnum):
    ROSTER_ROOT = 0
    SEALED_ROOT = 1


class ChainVerificationError(RuntimeError): ...


class AnchorRevertedError(RuntimeError): ...


class InsufficientFundsError(RuntimeError): ...


class ChainUnavailableError(RuntimeError): ...


def _redact_rpc_endpoint(uri: str) -> str:
    parts = urlsplit(uri)
    hostname = parts.hostname or ""
    if ":" in hostname:
        hostname = f"[{hostname}]"
    if parts.port is not None:
        hostname += f":{parts.port}"
    return urlunsplit((parts.scheme, hostname, "", "", ""))


async def verify(
    w3: AsyncWeb3,
    contract: AsyncContract,
    expected_chain_id: int,
    expected_writer: ChecksumAddress,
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
    writer = await contract.functions.writer().call()
    if writer != expected_writer:
        raise ChainVerificationError(
            f"contract authorizes {writer}, this service signs as {expected_writer}"
        )


def to_subject_id(motion_id: uuid.UUID) -> bytes:
    return motion_id.bytes.ljust(32, b"\x00")


async def commit(
    w3: AsyncWeb3,
    contract: AsyncContract,
    motion_id: uuid.UUID,
    kind: Kind,
    root: bytes,
    private_key: str,
    chain_id: int,
    *,
    nonce_lock: asyncio.Lock,
) -> TxReceipt:
    account = Account.from_key(private_key)
    subject_id = to_subject_id(motion_id)
    try:
        async with nonce_lock:
            tx = await contract.functions.commit(
                subject_id, kind, root
            ).build_transaction(
                {
                    "from": account.address,
                    "nonce": await w3.eth.get_transaction_count(
                        account.address, "pending"
                    ),
                    "chainId": chain_id,
                }
            )
            signed = Account.sign_transaction(tx, private_key)
            tx_hash = await w3.eth.send_raw_transaction(signed.raw_transaction)
    except Exception as exc:
        if "insufficient funds" in str(exc).lower():
            raise InsufficientFundsError(
                "anchor wallet has insufficient funds"
            ) from exc
        raise
    receipt = await w3.eth.wait_for_transaction_receipt(
        tx_hash, timeout=RECEIPT_TIMEOUT_SECONDS
    )
    if receipt["status"] != 1:
        raise AnchorRevertedError(
            f"anchor tx reverted: {receipt['transactionHash'].hex()}"
        )
    on_chain_commitment = await contract.functions.commitments(subject_id, kind).call()
    if on_chain_commitment != root:
        raise RuntimeError(
            f"could not verify anchoring, root: {root.hex()}, "
            f"on-chain: {on_chain_commitment.hex()}"
        )
    return receipt


def connect(
    rpc_url: str, contract_address: ChecksumAddress, abi_path: Path
) -> tuple[AsyncWeb3, AsyncContract]:
    w3 = AsyncWeb3(AsyncWeb3.AsyncHTTPProvider(rpc_url))
    abi = json.loads(abi_path.read_text())["abi"]
    contract = w3.eth.contract(address=contract_address, abi=abi)
    return w3, contract


async def read_roster_anchor(contract: AsyncContract, motion_id: uuid.UUID) -> bytes:
    try:
        return await contract.functions.commitments(
            to_subject_id(motion_id), Kind.ROSTER_ROOT
        ).call()
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        raise ChainUnavailableError("roster anchor unreadable") from exc
