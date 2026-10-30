import uuid
from decimal import Decimal

import pytest
from eth_abi.exceptions import ValueOutOfBounds

from app.chain import Kind
from app.models import Outcome, QuorumBasis
from app.signing import decision_digest, roster_digest
from tests.vectors import DIGEST_VECTORS


def test_roster_digest():
    row = DIGEST_VECTORS["roster_digest"][0]
    got = roster_digest(
        uuid.UUID(row["motion_id"]),
        Kind(row["kind"]),
        row["preimage_version"],
        bytes.fromhex(row["roster_root"]),
    )
    assert got.hex() == row["expected_hex"]


def test_decision_digest():
    for row in DIGEST_VECTORS["decision_digest"]:
        got = decision_digest(
            uuid.UUID(row["motion_id"]),
            Kind(row["kind"]),
            row["preimage_version"],
            bytes.fromhex(row["roster_root"]),
            bytes.fromhex(row["sealed_root"]),
            Decimal(row["threshold"]),
            QuorumBasis(row["quorum_basis"]),
            Decimal(row["quorum_threshold"]),
            Decimal(row["tally_yes"]),
            Decimal(row["tally_no"]),
            row["quorum_met"],
            Outcome(row["outcome"]),
        )
        assert got.hex() == row["expected_hex"]


def test_the_app_does_not_encode_past_the_limit():
    row = DIGEST_VECTORS["rejected_decimal"][2]
    decision = DIGEST_VECTORS["decision_digest"][0]
    with pytest.raises(ValueOutOfBounds):
        _ = decision_digest(
            uuid.UUID(decision["motion_id"]),
            Kind(decision["kind"]),
            decision["preimage_version"],
            bytes.fromhex(decision["roster_root"]),
            bytes.fromhex(decision["sealed_root"]),
            Decimal(decision["threshold"]),
            QuorumBasis(decision["quorum_basis"]),
            Decimal(decision["quorum_threshold"]),
            Decimal(row["value"]),
            Decimal(decision["tally_no"]),
            decision["quorum_met"],
            Outcome(decision["outcome"]),
        )
