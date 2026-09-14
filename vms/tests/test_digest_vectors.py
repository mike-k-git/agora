import uuid
from decimal import Decimal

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
