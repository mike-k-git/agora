"""Checks one receipt from the vms voting engine. Offline by default.

Three checks run without a network. The inclusion path folds to the
`sealed_root` of the receipt. The twelve decision scalars rebuild the
digest that the receipt publishes as `signed_decision.primitive`. The
signature recovers to one address. The caller names that address with
`--signer`. This file names no address of its own.

The three checks prove two things. They prove that the anchor wallet
signed the published scalars. They prove that the ballot of the voter is
in the sealed tree. They do not prove when the signing happened. They do
not prove that the tallies match the ballots. They do not prove that the
named signer is the anchor wallet. The offline check tests the address
that the caller gives, and nothing more. No route publishes ballot-level
data, so nothing here attests the set from which the engine computed the
tallies.

`--rpc <url>`, `--contract <address>` and `--chain-id <int>` add three
chain reads. Give all three together. Do not give `--signer` with them.
`read_writer()` then supplies the signer address. The signer is therefore
the one that the contract authorizes, and not one that the caller asserts.
`read_slot()` supplies the anchored digest, and this file compares that
digest to the rebuilt one. That comparison binds the decision to a block
and to a moment.

The reader supplies the contract address. The project never supplies it. An
address that arrives with the thing that it authenticates would let the
service name a contract that the service controls. The slot read would then
agree with whatever that contract holds. Obtain the chain id, the contract
address and the signer address from the operator.
"""

import argparse
import json
import re
import sys
import uuid
from collections.abc import Sequence
from hashlib import sha256
from http.client import HTTPResponse
from pathlib import Path
from typing import TYPE_CHECKING, NotRequired, TypedDict, cast
from urllib.error import URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from eth_account import Account
from eth_account.messages import encode_defunct
from eth_typing import URI, ChecksumAddress
from eth_utils.address import is_checksum_address, to_checksum_address

if TYPE_CHECKING:
    from tests.payloads import ReceiptResponseBody

# Anvil's #0 address: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266


def node(left: bytes, right: bytes) -> bytes:
    return sha256(b"\x01" + left + right).digest()


def fold_path(
    leaf: bytes, leaf_index: int, leaf_count: int, path: list[bytes]
) -> bytes:
    if leaf_count < 1 or not (0 <= leaf_index < leaf_count):
        raise ValueError("malformed leaf index or count")
    i = 0
    try:
        while leaf_count > 1:
            sibling = leaf_index ^ 1
            if sibling == leaf_count:
                pass
            elif leaf_index % 2 == 0:
                leaf = node(leaf, path[i])
                i += 1
            else:
                leaf = node(path[i], leaf)
                i += 1
            leaf_index //= 2
            leaf_count = (leaf_count + 1) // 2
    except IndexError as exc:
        raise ValueError("merkle path length does not match the tree") from exc
    if i != len(path):
        raise ValueError("merkle path length does not match the tree")
    return leaf


CHOICES = frozenset({"yes", "no", "withdrawn"})


def choice(value: str) -> str:
    if value not in CHOICES:
        raise ValueError("unknown choice")
    return value


QUORUM_BASIS = frozenset({"weight", "headcount"})


def quorum_basis(value: str) -> str:
    if value not in QUORUM_BASIS:
        raise ValueError("unknown quorum basis")
    return value


OUTCOMES = frozenset({"passed", "failed", "no_quorum"})


def outcome(value: str) -> str:
    if value not in OUTCOMES:
        raise ValueError("unknown outcome")
    return value


def commitment(receipt: ReceiptResponseBody) -> bytes:
    u = receipt["unit_id"].encode()
    msg = b"".join([u, bytes.fromhex(receipt["salt"])])
    return sha256(msg).digest()


def canonical(value: str) -> str:
    _ = scaled(value)
    return value


def ballot_leaf(
    motion_id: str, commitment_hash: bytes, vote: str, weight: str
) -> bytes:
    return sha256(
        b"\x00"
        + motion_id.encode()
        + commitment_hash
        + choice(vote).encode()
        + canonical(weight).encode()
    ).digest()


def rebuild_leaf(receipt: ReceiptResponseBody) -> bytes:
    return ballot_leaf(
        receipt["motion_id"], commitment(receipt), receipt["choice"], receipt["weight"]
    )


class RpcError(TypedDict):
    code: int
    message: str


class RpcResponse(TypedDict):
    jsonrpc: str
    id: int
    result: NotRequired[str]
    error: NotRequired[RpcError]


KIND = (1).to_bytes(32, "big")


def pad32_right(motion_id: str) -> bytes:
    return uuid.UUID(motion_id).bytes.ljust(32, b"\x00")


def rpc_request(rpc: URI, method: str, params: Sequence[object]) -> str:
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    }

    body = json.dumps(payload).encode("utf-8")

    req = Request(
        url=rpc,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with cast(HTTPResponse, urlopen(req, timeout=5.0)) as response:
            parsed = cast("RpcResponse", json.loads(response.read()))
    except URLError as e:
        print(f"failed to connect to {rpc}: {e.reason}", file=sys.stderr)
        sys.exit(1)

    if "error" in parsed:
        print(f"RPC Error: {parsed['error']['message']}", file=sys.stderr)
        sys.exit(1)

    if "result" not in parsed:
        print("unexpected response", file=sys.stderr)
        sys.exit(1)

    return parsed["result"]


def eth_call(rpc: URI, to: ChecksumAddress, data: str) -> bytes:
    method = "eth_call"
    params = [{"to": to, "data": data}, "latest"]
    result = rpc_request(rpc, method, params)
    if result == "0x":
        print("no contract at this address", file=sys.stderr)
        sys.exit(1)

    if len(result) != 66:
        print(
            f"unexpected response length: {len(result)} (expected 66)",
            file=sys.stderr,
        )
        sys.exit(1)

    return bytes.fromhex(result[2:])


def read_chain_id(rpc: URI) -> int:
    method = "eth_chainId"
    params: Sequence[object] = []
    result = rpc_request(rpc, method, params)
    return int(result, 16)


def read_writer(rpc: URI, contract: ChecksumAddress) -> ChecksumAddress:
    word = eth_call(rpc, contract, "0x453a2abc")
    return to_checksum_address(word[-20:])


def read_slot(rpc: URI, contract: ChecksumAddress, motion_id: str) -> bytes:
    motion_id_word = pad32_right(motion_id)

    data = "0x4a50fef1" + motion_id_word.hex() + KIND.hex()
    return eth_call(rpc, contract, data)


SCALED = re.compile(r"[0-9]+\.[0-9]{4}")


def scaled(value: str) -> int:
    if not SCALED.fullmatch(value):
        raise ValueError("input must have exactly 4 fractional digits (e.g., 123.4567)")
    n = int(value.replace(".", ""))
    if n >= 2**64:
        raise ValueError(f"result ({n}) exceeds 2^64 limit")
    return n


def version(value: object) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError("preimage version is not an integer")
    if not 0 <= value <= 65535:
        raise ValueError("preimage version is out of uint16 range")
    return value


def flag(value: object) -> int:
    if not isinstance(value, bool):
        raise ValueError("quorum_met is not a bool")
    return 1 if value else 0


def rebuild_digest(receipt: ReceiptResponseBody) -> bytes:
    return sha256(
        pad32_right(receipt["motion_id"])
        + KIND
        + version(receipt["signed_decision"]["preimage_version"]).to_bytes(32, "big")
        + bytes.fromhex(receipt["roster_root"])
        + bytes.fromhex(receipt["sealed_root"])
        + scaled(receipt["threshold"]).to_bytes(32, "big")
        + quorum_basis(receipt["quorum_basis"]).encode().ljust(32, b"\x00")
        + scaled(receipt["quorum_threshold"]).to_bytes(32, "big")
        + scaled(receipt["tally_yes"]).to_bytes(32, "big")
        + scaled(receipt["tally_no"]).to_bytes(32, "big")
        + flag(receipt["quorum_met"]).to_bytes(32, "big")
        + outcome(receipt["outcome"]).encode().ljust(32, b"\x00")
    ).digest()


def http_url(value: str) -> URI:
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise argparse.ArgumentTypeError(f"'{value}' is not a valid HTTP/HTTPS URL.")
    return cast(URI, value)


def existing_path(value: str) -> Path:
    path = Path(value)
    if not path.exists():
        raise argparse.ArgumentTypeError(f"Path '{value}' does not exist.")
    return path


def checksum_address(value: str) -> ChecksumAddress:
    if not is_checksum_address(value):
        raise argparse.ArgumentTypeError(f"'{value}' is not a valid Ethereum address.")
    return to_checksum_address(value)


class Args(argparse.Namespace):
    receipt: Path = Path()
    rpc: URI | None = None
    contract: ChecksumAddress | None = None
    chain_id: int | None = None
    signer: ChecksumAddress | None = None


def main():
    parser = argparse.ArgumentParser()
    _ = parser.add_argument("receipt", type=existing_path)
    _ = parser.add_argument("--rpc", type=http_url)
    _ = parser.add_argument("--contract", type=checksum_address)
    _ = parser.add_argument("--chain-id", type=int)
    _ = parser.add_argument("--signer", type=checksum_address)
    args = parser.parse_args(namespace=Args())
    chain: tuple[URI, ChecksumAddress, int] | None = None
    if args.rpc is not None and args.contract is not None and args.chain_id is not None:
        chain = (args.rpc, args.contract, args.chain_id)
    elif args.rpc is not None or args.contract is not None or args.chain_id is not None:
        parser.error("--rpc, --contract, and --chain-id must be used together.")
    if args.rpc is not None and args.signer is not None:
        parser.error("--signer and the chain triple are alternatives")
    if chain is None and args.signer is None:
        parser.error("--signer or the chain triple must be provided")
    receipt = cast("ReceiptResponseBody", json.loads(args.receipt.read_text()))

    leaf = rebuild_leaf(receipt)
    built = fold_path(
        leaf,
        receipt["leaf_index"],
        receipt["leaf_count"],
        [bytes.fromhex(p) for p in receipt["merkle_path"]],
    ).hex()

    if built == receipt["sealed_root"]:
        print("PASS -- Sealed root match", flush=True)
    else:
        print(
            f"FAIL -- Root mismatch: rebuilt root {built} "
            + f"!= provided root {receipt['sealed_root']}",
            file=sys.stderr,
        )
        sys.exit(1)

    local_digest = rebuild_digest(receipt)

    if local_digest != bytes.fromhex(receipt["signed_decision"]["primitive"]):
        print(
            f"FAIL -- Digest mismatch: rebuilt digest {local_digest.hex()} "
            + f"!= provided digest {receipt['signed_decision']['primitive']}",
            file=sys.stderr,
        )
        sys.exit(1)
    else:
        print("PASS -- Digest match", flush=True)

    signer: ChecksumAddress
    if chain:
        rpc, contract, chain_id = chain
        actual = read_chain_id(rpc)
        if actual != chain_id:
            print(
                f"FAIL -- Chain ID mismatch: actual ID {actual} "
                + f"!= provided ID {chain_id}",
                file=sys.stderr,
            )
            sys.exit(1)
        print("PASS -- Chain id match", flush=True)
        signer = read_writer(rpc, contract)
    elif args.signer is not None:
        signer = args.signer
    else:
        # rejected at parse time
        parser.error("--signer or the chain triple must be provided")

    recovered_signer = cast(
        ChecksumAddress,
        Account.recover_message(
            encode_defunct(local_digest),
            signature=receipt["signed_decision"]["signature"],
        ),
    )
    if recovered_signer == signer:
        print("PASS -- Signature match", flush=True)
    else:
        print(
            f"FAIL -- Signer mismatch: actual signer {recovered_signer} "
            + f"!= provided signer {signer}",
            file=sys.stderr,
        )
        sys.exit(1)

    if chain:
        rpc, contract, _ = chain
        slot_bytes = read_slot(rpc, contract, receipt["motion_id"])

        if slot_bytes == b"\x00" * 32:
            print(
                "FAIL -- Never sealed on this chain",
                file=sys.stderr,
            )
            sys.exit(1)

        if slot_bytes != local_digest:
            print(
                f"FAIL -- Commitment mismatch: on-chain slot 0x{slot_bytes.hex()} "
                + f"!= local digest 0x{local_digest.hex()}",
                file=sys.stderr,
            )
            sys.exit(1)

        print("PASS -- Commitment match", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAIL -- {exc}", file=sys.stderr)
        sys.exit(1)
