from hashlib import sha256

from tests.payloads import ReceiptResponseBody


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


def rebuild_roster_leaf(motion_id: str, unit_id: str, weight_str: str) -> bytes:
    return sha256(
        b"\x02" + motion_id.encode() + unit_id.encode() + weight_str.encode()
    ).digest()


def rebuild_policy_leaf(
    motion_id: str, threshold: str, quorum_basis: str, quorum_threshold: str
) -> bytes:
    return sha256(
        b"\x03"
        + motion_id.encode()
        + threshold.encode()
        + quorum_basis.encode()
        + quorum_threshold.encode()
    ).digest()
