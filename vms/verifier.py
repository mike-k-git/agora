import argparse
import json
import sys
from hashlib import sha256
from pathlib import Path
from typing import TYPE_CHECKING, cast

from eth_account import Account
from eth_account.messages import encode_defunct
from eth_typing import ChecksumAddress

if TYPE_CHECKING:
    from tests.payloads import ReceiptResponseBody

# Anvil's #0 address
ANCHOR_WALLET_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"


def node(left: bytes, right: bytes) -> bytes:
    return sha256(b"\x01" + left + right).digest()


def fold_path(
    leaf: bytes, leaf_index: int, leaf_count: int, path: list[bytes]
) -> bytes:
    i = 0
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
    return leaf


def commitment(receipt: ReceiptResponseBody) -> bytes:
    u = receipt["unit_id"].encode()
    msg = b"".join([u, bytes.fromhex(receipt["salt"])])
    return sha256(msg).digest()


def rebuild_leaf(receipt: ReceiptResponseBody) -> bytes:
    return sha256(
        b"\x00"
        + receipt["motion_id"].encode()
        + commitment(receipt)
        + receipt["choice"].encode()
        + receipt["weight"].encode()
    ).digest()


def main():
    parser = argparse.ArgumentParser()
    _ = parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    receipt_path = cast(Path, args.receipt)
    receipt = cast("ReceiptResponseBody", json.loads(receipt_path.read_text()))
    leaf = rebuild_leaf(receipt)
    built = fold_path(
        leaf,
        receipt["leaf_index"],
        receipt["leaf_count"],
        [bytes.fromhex(p) for p in receipt["merkle_path"]],
    ).hex()

    if built == receipt["signed_root"]["root"]:
        print(f"PASS -- {receipt_path}")
    else:
        print(f"-- FAIL --\ngot: {built}\nwant: {receipt['signed_root']['root']}")
        sys.exit(1)

    recovered_signer = cast(
        ChecksumAddress,
        Account.recover_message(
            encode_defunct(bytes.fromhex(receipt["signed_root"]["root"])),
            signature=receipt["signed_root"]["signature"],
        ),
    )
    if recovered_signer == ANCHOR_WALLET_ADDRESS:
        print("PASS -- signature is verified")
    else:
        print(f"-- FAIL --\ngot: {recovered_signer}\nwant: {ANCHOR_WALLET_ADDRESS}")
        sys.exit(1)


if __name__ == "__main__":
    main()
