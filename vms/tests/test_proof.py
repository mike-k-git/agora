import uuid
from collections.abc import Iterable
from decimal import Decimal

import pytest

from app.merkle import merkle_root, policy_leaf, roster_leaf
from app.models import QuorumBasis
from app.proof import ProofError, roster_tree

MOTION = uuid.UUID("c3b02446-0e17-4250-892e-60bd6f484f3d")
UNIT_A = uuid.UUID("2d0773fe-c8f4-47ff-a755-b35ea5110f1e")
UNIT_B = uuid.UUID("6bad8dd6-b358-4665-a6a8-42418809a21f")
POLICY = (Decimal("0.5000"), QuorumBasis.weight, Decimal("0.5000"))


def tree(entries: Iterable[tuple[uuid.UUID, Decimal]]):
    return roster_tree(MOTION, entries, *POLICY)


def test_roster_tree_root():
    _, root = tree([(UNIT_A, Decimal("1")), (UNIT_B, Decimal("2.5"))])
    expected = merkle_root(
        [
            roster_leaf(MOTION, UNIT_A, Decimal("1")),
            roster_leaf(MOTION, UNIT_B, Decimal("2.5")),
            policy_leaf(MOTION, *POLICY),
        ]
    )
    assert root == expected


def test_roster_tree_keeps_the_input_order():
    units, _ = tree([(UNIT_B, Decimal("1")), (UNIT_A, Decimal("1"))])
    assert list(units) == [UNIT_B, UNIT_A]


def test_roster_tree_collapses_co_owners():
    units, root = tree([(UNIT_A, Decimal("1")), (UNIT_A, Decimal("1.0000"))])
    assert units == {UNIT_A: Decimal("1")}
    assert root == merkle_root(
        [roster_leaf(MOTION, UNIT_A, Decimal("1")), policy_leaf(MOTION, *POLICY)]
    )


def test_roster_tree_rejects_a_weight_conflict():
    with pytest.raises(ProofError) as caught:
        _ = tree([(UNIT_A, Decimal("1")), (UNIT_A, Decimal("2"))])
    assert caught.value.detail == "roster_weights_disagree"
