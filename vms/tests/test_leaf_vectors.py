import uuid
from decimal import Decimal

import pytest

from app.merkle import (
    ballot_leaf,
    canonical_decimal,
    commitment,
    inclusion_path,
    merkle_root,
    node,
    policy_leaf,
    roster_leaf,
)
from app.models import Choice, QuorumBasis
from tests.merkle_helpers import rebuild_policy_leaf, rebuild_roster_leaf
from tests.vectors import VECTORS, VectorsPolicyLeaf, VectorsRosterLeaf


def test_commitment_known_value():
    row = VECTORS["commitment"][0]
    got = commitment(uuid.UUID(row["unit_id"]), bytes.fromhex(row["salt_hex"]))
    assert got.hex() == row["expected_hex"]


def test_node_known_value():
    row = VECTORS["node"][0]
    got = node(bytes.fromhex(row["left_hex"]), bytes.fromhex(row["right_hex"]))
    assert got.hex() == row["expected_hex"]


def test_ballot_leaf():
    rows = VECTORS["ballot_leaf"]

    yes = rows[0]

    got = ballot_leaf(
        uuid.UUID(yes["motion_id"]),
        bytes.fromhex(yes["commitment_hex"]),
        Choice(yes["choice"]),
        Decimal(yes["weight"]),
    )
    assert got.hex() == yes["expected_hex"]

    no = rows[1]
    got = ballot_leaf(
        uuid.UUID(no["motion_id"]),
        bytes.fromhex(no["commitment_hex"]),
        Choice(no["choice"]),
        Decimal(no["weight"]),
    )
    assert got.hex() == no["expected_hex"]

    withdrawn = rows[2]
    got = ballot_leaf(
        uuid.UUID(withdrawn["motion_id"]),
        bytes.fromhex(withdrawn["commitment_hex"]),
        Choice(withdrawn["choice"]),
        Decimal(withdrawn["weight"]),
    )
    assert got.hex() == withdrawn["expected_hex"]


def test_roster_leaf():
    rows = VECTORS["roster_leaf"]

    first = rows[0]

    got = roster_leaf(
        uuid.UUID(first["motion_id"]),
        uuid.UUID(first["unit_id"]),
        Decimal(first["weight"]),
    )
    assert got.hex() == first["expected_hex"]

    second = rows[1]

    got = roster_leaf(
        uuid.UUID(second["motion_id"]),
        uuid.UUID(second["unit_id"]),
        Decimal(second["weight"]),
    )
    assert got.hex() == second["expected_hex"]

    third = rows[2]

    got = roster_leaf(
        uuid.UUID(third["motion_id"]),
        uuid.UUID(third["unit_id"]),
        Decimal(third["weight"]),
    )
    assert got.hex() == third["expected_hex"]


def test_policy_leaf():
    rows = VECTORS["policy_leaf"]

    first = rows[0]

    got = policy_leaf(
        uuid.UUID(first["motion_id"]),
        Decimal(first["threshold"]),
        QuorumBasis(first["quorum_basis"]),
        Decimal(first["quorum_threshold"]),
    )
    assert got.hex() == first["expected_hex"]

    second = rows[1]

    got = policy_leaf(
        uuid.UUID(second["motion_id"]),
        Decimal(second["threshold"]),
        QuorumBasis(second["quorum_basis"]),
        Decimal(second["quorum_threshold"]),
    )
    assert got.hex() == second["expected_hex"]

    third = rows[2]

    got = policy_leaf(
        uuid.UUID(third["motion_id"]),
        Decimal(third["threshold"]),
        QuorumBasis(third["quorum_basis"]),
        Decimal(third["quorum_threshold"]),
    )
    assert got.hex() == third["expected_hex"]


def test_merkle_root():
    rows = VECTORS["merkle_root"]

    empty_root = rows[0]

    got = merkle_root([bytes.fromhex(leaf) for leaf in empty_root["leaves"]])
    assert got.hex() == empty_root["expected_hex"]

    one_leaf = rows[1]

    got = merkle_root([bytes.fromhex(leaf) for leaf in one_leaf["leaves"]])
    assert got.hex() == one_leaf["expected_hex"]

    two_leaves = rows[2]

    got = merkle_root([bytes.fromhex(leaf) for leaf in two_leaves["leaves"]])
    assert got.hex() == two_leaves["expected_hex"]

    two_full_levels = rows[3]

    got = merkle_root([bytes.fromhex(leaf) for leaf in two_full_levels["leaves"]])
    assert got.hex() == two_full_levels["expected_hex"]

    two_promotions = rows[4]

    got = merkle_root([bytes.fromhex(leaf) for leaf in two_promotions["leaves"]])
    assert got.hex() == two_promotions["expected_hex"]


def test_merkle_inclusion():
    rows = VECTORS["verify_inclusion"]

    sorted_leaves = [bytes.fromhex(leaf) for leaf in rows[0]["sorted_leaves"]]
    index = rows[0]["leaf_index"]

    got = inclusion_path(sorted_leaves, index)
    assert got == [bytes.fromhex(leaf) for leaf in rows[0]["path"]]

    sorted_leaves2 = [bytes.fromhex(leaf) for leaf in rows[1]["sorted_leaves"]]
    index2 = rows[1]["leaf_index"]

    got = inclusion_path(sorted_leaves2, index2)
    assert got == [bytes.fromhex(leaf) for leaf in rows[1]["path"]]


@pytest.mark.parametrize(
    "row",
    VECTORS["roster_leaf"],
    ids=[f"roster_leaf[{i}]" for i, _ in enumerate(VECTORS["roster_leaf"])],
)
def test_roster_helper_vectors(row: VectorsRosterLeaf):
    got = rebuild_roster_leaf(
        row["motion_id"], row["unit_id"], canonical_decimal(Decimal(row["weight"]))
    )
    assert got.hex() == row["expected_hex"]


@pytest.mark.parametrize(
    "row",
    VECTORS["policy_leaf"],
    ids=[f"policy_leaf[{i}]" for i, _ in enumerate(VECTORS["policy_leaf"])],
)
def test_policy_helper_vectors(row: VectorsPolicyLeaf):
    got = rebuild_policy_leaf(
        row["motion_id"],
        canonical_decimal(Decimal(row["threshold"])),
        row["quorum_basis"],
        canonical_decimal(Decimal(row["quorum_threshold"])),
    )
    assert got.hex() == row["expected_hex"]
