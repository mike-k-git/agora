import uuid
from decimal import Decimal
from hashlib import sha256

from app.models import Choice, QuorumBasis

BALLOT_PREFIX = 0x00
INTERNAL_NODE_PREFIX = 0x01
ROSTER_LEAF_PREFIX = 0x02
POLICY_LEAF_PREFIX = 0x03

DECIMAL_QUANT = Decimal("0.0001")


def canonical_decimal(value: Decimal) -> str:
    return str(value.quantize(DECIMAL_QUANT))


def canonical_weight(weight: Decimal) -> str:
    return canonical_decimal(weight)


def commitment(unit_id: uuid.UUID, salt: bytes) -> bytes:
    u = str(unit_id).encode()
    msg = b"".join([u, salt])
    return sha256(msg).digest()


def policy_leaf(
    motion_id: uuid.UUID,
    threshold: Decimal,
    quorum_basis: QuorumBasis,
    quorum_threshold: Decimal,
) -> bytes:
    prefix = bytes([POLICY_LEAF_PREFIX])
    m = str(motion_id).encode()
    t = canonical_decimal(threshold).encode()
    qb = quorum_basis.encode()
    qt = canonical_decimal(quorum_threshold).encode()
    msg = b"".join([prefix, m, t, qb, qt])
    return sha256(msg).digest()


def ballot_leaf(
    motion_id: uuid.UUID, commitment: bytes, choice: Choice, weight: Decimal
) -> bytes:
    prefix = bytes([BALLOT_PREFIX])
    m = str(motion_id).encode()
    c = choice.encode()
    w = canonical_weight(weight).encode()
    msg = b"".join([prefix, m, commitment, c, w])
    return sha256(msg).digest()


def roster_leaf(
    motion_id: uuid.UUID,
    unit_id: uuid.UUID,
    weight: Decimal,
) -> bytes:
    prefix = bytes([ROSTER_LEAF_PREFIX])
    m = str(motion_id).encode()
    u = str(unit_id).encode()
    w = canonical_weight(weight).encode()
    msg = b"".join([prefix, m, u, w])
    return sha256(msg).digest()


def merkle_root(leaves: list[bytes]) -> bytes:
    if not leaves:
        return sha256(b"").digest()

    level = sorted(leaves)

    while len(level) > 1:
        next_level: list[bytes] = []
        for i in range(0, len(level), 2):
            if i + 1 < len(level):
                next_level.append(node(level[i], level[i + 1]))
            else:
                next_level.append(level[i])
        level = next_level
    return level[0]


def node(left: bytes, right: bytes) -> bytes:
    prefix = bytes([INTERNAL_NODE_PREFIX])
    msg = b"".join([prefix, left, right])
    return sha256(msg).digest()


def inclusion_path(leaves: list[bytes], leaf_index: int) -> list[bytes]:
    level = leaves
    index = leaf_index
    path: list[bytes] = []
    while len(level) > 1:
        sibling = index ^ 1
        if sibling < len(level):
            path.append(level[sibling])

        next_level: list[bytes] = []
        for i in range(0, len(level), 2):
            if i + 1 < len(level):
                next_level.append(node(level[i], level[i + 1]))
            else:
                next_level.append(level[i])
        level = next_level
        index //= 2
    return path
