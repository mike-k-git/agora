import json
import random
import secrets
import uuid
from hashlib import sha256

from eth_account.messages import encode_defunct
from web3 import Account

CHOICES = ["yes", "no", "abstain"]
WEIGHTS = ["1.0000", "0.5000", "2.5000"]

# Anvil's #0 address
ANCHOR_PRIVATE_KEY = (
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
)


def sign(root: bytes) -> bytes:
    msg = encode_defunct(root)
    signed = Account.sign_message(msg, private_key=ANCHOR_PRIVATE_KEY)
    return signed.signature


def commitment(unit_id: str, salt: str) -> bytes:
    u = unit_id.encode()
    msg = b"".join([u, bytes.fromhex(salt)])
    return sha256(msg).digest()


def rebuild_leaf(
    motion_id: str, unit_id: str, salt: str, choice: str, weight: str
) -> bytes:
    return sha256(
        b"\x00"
        + motion_id.encode()
        + commitment(unit_id, salt)
        + choice.encode()
        + weight.encode()
    ).digest()


def merkle_root(leaves: list[bytes]) -> bytes:
    if not leaves:
        return sha256(b"").digest()

    level = leaves

    while len(level) > 1:
        next_level = []
        for i in range(0, len(level), 2):
            if i + 1 < len(level):
                next_level.append(node(level[i], level[i + 1]))
            else:
                next_level.append(level[i])
        level = next_level
    return level[0]


def node(left: bytes, right: bytes) -> bytes:
    return sha256(b"\x01" + left + right).digest()


def inclusion_path(leaves: list[bytes], leaf_index: int) -> list[bytes]:
    level = leaves
    index = leaf_index
    path = []
    while len(level) > 1:
        sibling = index ^ 1
        if sibling < len(level):
            path.append(level[sibling])

        next_level = []
        for i in range(0, len(level), 2):
            if i + 1 < len(level):
                next_level.append(node(level[i], level[i + 1]))
            else:
                next_level.append(level[i])
        level = next_level
        index //= 2
    return path


def generate_receipt():
    N = 500  # leaf_count
    idx = 10  # leaf_index
    motion_id = uuid.uuid4()
    leaves = []
    for _ in range(N):
        unit_id = uuid.uuid4()
        choice = random.choice(CHOICES)
        weight = random.choice(WEIGHTS)
        salt = secrets.token_bytes(32).hex()
        leaves.append(
            {
                "unit_id": unit_id,
                "choice": choice,
                "weight": weight,
                "salt": salt,
            }
        )
    leaves_digest = [
        rebuild_leaf(
            str(motion_id),
            str(leaf["unit_id"]),
            leaf["salt"],
            leaf["choice"],
            leaf["weight"],
        )
        for leaf in leaves
    ]

    sorted_leaves = sorted(leaves_digest)
    target = leaves_digest[idx]
    idx = sorted_leaves.index(target)
    root = merkle_root(sorted_leaves).hex()
    path = inclusion_path(sorted_leaves, idx)

    receipt = {
        "motion_id": str(motion_id),
        "unit_id": str(leaves[idx]["unit_id"]),
        "choice": leaves[idx]["choice"],
        "weight": leaves[idx]["weight"],
        "salt": leaves[idx]["salt"],
        "leaf_index": idx,
        "leaf_count": N,
        "merkle_path": [n.hex() for n in path],
        "signed_root": {"root": root, "signature": sign(bytes.fromhex(root)).hex()},
    }

    with open("receipt.json", "w") as f:
        json.dump(receipt, f, indent=4)


if __name__ == "__main__":
    generate_receipt()
