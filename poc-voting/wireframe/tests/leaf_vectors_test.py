import json
import uuid
from decimal import Decimal
from pathlib import Path

from app.merkle import (
    ballot_leaf,
    commitment,
    inclusion_path,
    merkle_root,
    node,
    roster_leaf,
)
from app.models import Choice


def test_commitment_known_value():
    row = json.loads((Path(__file__).parent / "vectors/leaf_vectors.json").read_text())[
        "commitment"
    ][0]
    got = commitment(uuid.UUID(row["unit_id"]), bytes.fromhex(row["salt_hex"]))
    assert got.hex() == row["expected_hex"]


def test_node_known_value():
    row = json.loads((Path(__file__).parent / "vectors/leaf_vectors.json").read_text())[
        "node"
    ][0]
    got = node(bytes.fromhex(row["left_hex"]), bytes.fromhex(row["right_hex"]))
    assert got.hex() == row["expected_hex"]


def test_ballot_leaf():
    rows = json.loads(
        (Path(__file__).parent / "vectors/leaf_vectors.json").read_text()
    )["ballot_leaf"]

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

    abstain = rows[2]
    got = ballot_leaf(
        uuid.UUID(abstain["motion_id"]),
        bytes.fromhex(abstain["commitment_hex"]),
        Choice(abstain["choice"]),
        Decimal(abstain["weight"]),
    )
    assert got.hex() == abstain["expected_hex"]

    withdrawn = rows[3]
    got = ballot_leaf(
        uuid.UUID(withdrawn["motion_id"]),
        bytes.fromhex(withdrawn["commitment_hex"]),
        Choice(withdrawn["choice"]),
        Decimal(withdrawn["weight"]),
    )
    assert got.hex() == withdrawn["expected_hex"]


def test_roster_leaf():
    rows = json.loads(
        (Path(__file__).parent / "vectors/leaf_vectors.json").read_text()
    )["roster_leaf"]

    eligible_no_reason = rows[0]

    got = roster_leaf(
        uuid.UUID(eligible_no_reason["motion_id"]),
        uuid.UUID(eligible_no_reason["unit_id"]),
        Decimal(eligible_no_reason["weight"]),
        eligible_no_reason["eligible"],
        eligible_no_reason["reason"],
    )
    assert got.hex() == eligible_no_reason["expected_hex"]

    ineligible_no_reason = rows[1]

    got = roster_leaf(
        uuid.UUID(ineligible_no_reason["motion_id"]),
        uuid.UUID(ineligible_no_reason["unit_id"]),
        Decimal(ineligible_no_reason["weight"]),
        ineligible_no_reason["eligible"],
        ineligible_no_reason["reason"],
    )
    assert got.hex() == ineligible_no_reason["expected_hex"]

    eligible_with_reason = rows[2]

    got = roster_leaf(
        uuid.UUID(eligible_with_reason["motion_id"]),
        uuid.UUID(eligible_with_reason["unit_id"]),
        Decimal(eligible_with_reason["weight"]),
        eligible_with_reason["eligible"],
        eligible_with_reason["reason"],
    )
    assert got.hex() == eligible_with_reason["expected_hex"]


def test_merkle_root():
    rows = json.loads(
        (Path(__file__).parent / "vectors/leaf_vectors.json").read_text()
    )["merkle_root"]

    empty_root = rows[0]

    got = merkle_root(empty_root["leaves"])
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
    rows = json.loads(
        (Path(__file__).parent / "vectors/leaf_vectors.json").read_text()
    )["verify_inclusion"]

    sorted_leaves = [bytes.fromhex(leaf) for leaf in rows[0]["sorted_leaves"]]
    index = rows[0]["leaf_index"]

    got = inclusion_path(sorted_leaves, index)
    assert got == [bytes.fromhex(leaf) for leaf in rows[0]["path"]]

    sorted_leaves2 = [bytes.fromhex(leaf) for leaf in rows[1]["sorted_leaves"]]
    index2 = rows[1]["leaf_index"]

    got = inclusion_path(sorted_leaves2, index2)
    assert got == [bytes.fromhex(leaf) for leaf in rows[1]["path"]]
