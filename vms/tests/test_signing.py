import uuid
from collections.abc import Callable
from decimal import Decimal

import pytest
from eth_utils.address import to_checksum_address

from app.base import Base
from app.chain import Kind, writer_address
from app.config import settings
from app.models import Decision, Outcome, QuorumBasis, RosterCommitment
from app.signing import decision_digest, roster_digest, sign
from app.verify import verify_signature
from tests.vectors import DIGEST_VECTORS

WRITER = writer_address(settings.anchor_wallet_private_key)

DD = DIGEST_VECTORS["decision_digest"][0]

DEFAULT_MOTION_ID: uuid.UUID = uuid.UUID(DD["motion_id"])
DEFAULT_KIND: Kind = Kind(DD["kind"])
DEFAULT_PREIMAGE_VERSION = DD["preimage_version"]
DEFAULT_ROSTER_ROOT: bytes = bytes.fromhex(DD["roster_root"])
DEFAULT_SEALED_ROOT: bytes = bytes.fromhex(DD["sealed_root"])
DEFAULT_THRESHOLD: Decimal = Decimal(DD["threshold"])
DEFAULT_QUORUM_BASIS: QuorumBasis = QuorumBasis(DD["quorum_basis"])
DEFAULT_QUORUM_THRESHOLD: Decimal = Decimal(DD["quorum_threshold"])
DEFAULT_TALLY_YES: Decimal = Decimal(DD["tally_yes"])
DEFAULT_TALLY_NO: Decimal = Decimal(DD["tally_no"])
DEFAULT_QUORUM_MET: bool = DD["quorum_met"]
DEFAULT_OUTCOME: Outcome = Outcome(DD["outcome"])


def digest(
    *,
    motion_id: uuid.UUID = DEFAULT_MOTION_ID,
    kind: Kind = DEFAULT_KIND,
    preimage_version: int = DEFAULT_PREIMAGE_VERSION,
    roster_root: bytes = DEFAULT_ROSTER_ROOT,
    sealed_root: bytes = DEFAULT_SEALED_ROOT,
    threshold: Decimal = DEFAULT_THRESHOLD,
    quorum_basis: QuorumBasis = DEFAULT_QUORUM_BASIS,
    quorum_threshold: Decimal = DEFAULT_QUORUM_THRESHOLD,
    tally_yes: Decimal = DEFAULT_TALLY_YES,
    tally_no: Decimal = DEFAULT_TALLY_NO,
    quorum_met: bool = DEFAULT_QUORUM_MET,
    outcome: Outcome = DEFAULT_OUTCOME,
) -> bytes:
    return decision_digest(
        motion_id,
        kind,
        preimage_version,
        roster_root,
        sealed_root,
        threshold,
        quorum_basis,
        quorum_threshold,
        tally_yes,
        tally_no,
        quorum_met,
        outcome,
    )


CASES: list[Callable[[], bytes]] = [
    lambda: digest(motion_id=uuid.UUID("08e4e787-d1fc-4ba1-9330-53c09bed48e4")),
    lambda: digest(kind=Kind.ROSTER_ROOT),
    lambda: digest(preimage_version=2),
    lambda: digest(roster_root=bytes.fromhex("3" * 64)),
    lambda: digest(sealed_root=bytes.fromhex("3" * 64)),
    lambda: digest(threshold=Decimal("0.6000")),
    lambda: digest(quorum_basis=QuorumBasis.weight),
    lambda: digest(quorum_threshold=Decimal("0.6000")),
    lambda: digest(tally_yes=Decimal("1.5000")),
    lambda: digest(tally_no=Decimal("2.0000")),
    lambda: digest(quorum_met=False),
    lambda: digest(outcome=Outcome.failed),
    lambda: digest(roster_root=DEFAULT_SEALED_ROOT, sealed_root=DEFAULT_ROSTER_ROOT),
]


@pytest.mark.parametrize(
    "case",
    CASES,
    ids=[
        "motion_id_mut",
        "kind_mut",
        "preimage_version_mut",
        "roster_root_mut",
        "sealed_root_mut",
        "threshold_mut",
        "quorum_basis_mut",
        "quorum_threshold_mut",
        "tally_yes_mut",
        "tally_no_mut",
        "quorum_met_mut",
        "outcome_mut",
        "roots_swap",
    ],
)
def test_decision_digest_with_mutation_conflicts(case: Callable[[], bytes]):
    assert case() != digest()


RD = DIGEST_VECTORS["roster_digest"][0]

DEFAULT_RD_MOTION_ID: uuid.UUID = uuid.UUID(RD["motion_id"])
DEFAULT_RD_KIND: Kind = Kind(RD["kind"])
DEFAULT_RD_PREIMAGE_VERSION = RD["preimage_version"]
DEFAULT_RD_ROSTER_ROOT: bytes = bytes.fromhex(RD["roster_root"])


def r_digest(
    *,
    motion_id: uuid.UUID = DEFAULT_RD_MOTION_ID,
    kind: Kind = DEFAULT_RD_KIND,
    preimage_version: int = DEFAULT_RD_PREIMAGE_VERSION,
    roster_root: bytes = DEFAULT_RD_ROSTER_ROOT,
) -> bytes:
    return roster_digest(motion_id, kind, preimage_version, roster_root)


R_CASES: list[Callable[[], bytes]] = [
    lambda: r_digest(motion_id=uuid.UUID("08e4e787-d1fc-4ba1-9330-53c09bed48e4")),
    lambda: r_digest(kind=Kind.SEALED_ROOT),
    lambda: r_digest(preimage_version=2),
    lambda: r_digest(roster_root=bytes.fromhex("8" * 64)),
]


@pytest.mark.parametrize(
    "case",
    R_CASES,
    ids=[
        "motion_id_mut",
        "kind_mut",
        "preimage_version_mut",
        "roster_root_mut",
    ],
)
def test_roster_digest_with_mutation_conflicts(case: Callable[[], bytes]):
    assert case() != r_digest()


def test_roster_and_decision_digests_differ_under_the_same_kind():
    assert RD["motion_id"] == DD["motion_id"]
    assert RD["roster_root"] == DD["roster_root"]
    assert RD["preimage_version"] == DD["preimage_version"]
    assert digest() != r_digest(kind=Kind.SEALED_ROOT)


# Input - Exception type mapping. verify_signature returns False anyways.
# two-byte value raises different types depending on its content.
#
# empty signature - builtins.IndexError
# two non-zero bytes - builtins.ValueError
# two zero bytes - eth_utils.exceptions.ValidationError
# 64 bytes - eth_utils.exceptions.ValidationError
# 65 bytes - eth_keys.exceptions.BadSignature


@pytest.mark.parametrize(
    "sig",
    [b"", b"\x01\x02", bytes(2), bytes(64), bytes(65)],
    ids=[
        "empty",
        "two_bytes",
        "two_zero_bytes",
        "64_zero_bytes",
        "65_zero_bytes",
    ],
)
def test_malformed_signature_is_rejected(sig: bytes):
    assert not verify_signature(digest(), sig, WRITER)


def test_signature_is_verified_only_against_writer():
    primitive = digest()
    sig = sign(primitive, settings.anchor_wallet_private_key)

    # Anvil account #0 is WRITER
    assert verify_signature(primitive, sig, WRITER)

    # Anvil account #1
    assert not verify_signature(
        primitive,
        sig,
        to_checksum_address("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"),
    )


def names(model: type[Base]) -> set[str]:
    return set(model.__table__.columns.keys())


def test_the_digest_is_not_a_stored_column():
    # The decision digest is rebuilt from these columns on every read and is stored in
    # none of them. If this list stops matching, either that stopped being true or the
    # list is stale.

    assert names(Decision) == {
        "id",
        "motion_id",
        "roster_commitment_id",
        "outcome",
        "tally_yes",
        "tally_no",
        "quorum_met",
        "sealed_root",
        "anchored_tx",
        "sealed_at",
        "signature",
        "preimage_version",
    }

    assert names(RosterCommitment) == {
        "id",
        "motion_id",
        "merkle_root",
        "signature",
        "preimage_version",
        "anchored_tx",
        "frozen_at",
    }


def test_the_signature_vector_is_the_vms_signature():
    row = DIGEST_VECTORS["signature"][0]
    assert row["digest_hex"] == DIGEST_VECTORS["decision_digest"][0]["expected_hex"]
    assert (
        sign(bytes.fromhex(row["digest_hex"]), row["private_key"]).hex()
        == row["signature_hex"]
    )
    assert verify_signature(
        bytes.fromhex(row["digest_hex"]),
        bytes.fromhex(row["signature_hex"]),
        to_checksum_address(row["signer"]),
    )
