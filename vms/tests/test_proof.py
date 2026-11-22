import uuid
from collections.abc import Iterable
from decimal import Decimal
from hashlib import sha256

import pytest

from app import chain
from app.config import settings
from app.merkle import merkle_root, policy_leaf, roster_leaf
from app.models import Decision, Motion, Outcome, QuorumBasis, RosterCommitment
from app.proof import (
    ProofError,
    RosterDiverged,
    RosterNotAnchored,
    roster_tree,
    verify_commitment,
    verify_decision,
    verify_roster,
)
from app.signing import PREIMAGE_VERSION, decision_digest, sign

MOTION = uuid.UUID("c3b02446-0e17-4250-892e-60bd6f484f3d")
UNIT_A = uuid.UUID("2d0773fe-c8f4-47ff-a755-b35ea5110f1e")
UNIT_B = uuid.UUID("6bad8dd6-b358-4665-a6a8-42418809a21f")
TWO_UNITS = [(UNIT_A, Decimal("1.0000")), (UNIT_B, Decimal("1.0000"))]
POLICY = (Decimal("0.5000"), QuorumBasis.weight, Decimal("0.5000"))
LEAVES = [sha256(b"a").digest(), sha256(b"b").digest()]
ROSTER_ROOT = sha256(b"roster").hexdigest()
ANOTHER_ROOT = merkle_root(LEAVES[:1]).hex()
ANOTHER_SIGNATURE = sign(bytes(32), settings.anchor_wallet_private_key).hex()


def tree(entries: Iterable[tuple[uuid.UUID, Decimal]]):
    return roster_tree(MOTION, entries, *POLICY)


_, ANCHOR = tree(TWO_UNITS)
STORED = RosterCommitment(
    id=uuid.UUID("c9b7f1ac-a936-4ac2-9187-b302dc111ae9"), merkle_root=ANCHOR.hex()
)


def sealed() -> tuple[Motion, Decision, bytes]:
    motion = Motion(
        id=MOTION,
        threshold=POLICY[0],
        quorum_basis=POLICY[1],
        quorum_threshold=POLICY[2],
    )
    sealed_root = merkle_root(LEAVES)
    primitive = decision_digest(
        MOTION,
        chain.Kind.SEALED_ROOT,
        PREIMAGE_VERSION,
        bytes.fromhex(ROSTER_ROOT),
        sealed_root,
        *POLICY,
        Decimal("1"),
        Decimal("0"),
        True,
        Outcome.passed,
    )
    decision = Decision(
        motion_id=MOTION,
        sealed_root=sealed_root.hex(),
        tally_yes=Decimal("1"),
        tally_no=Decimal("0"),
        quorum_met=True,
        outcome=Outcome.passed,
        preimage_version=PREIMAGE_VERSION,
        signature=sign(primitive, settings.anchor_wallet_private_key).hex(),
    )
    return motion, decision, primitive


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


def test_verify_decision_returns_the_digest():
    motion, decision, primitive = sealed()
    assert verify_decision(motion, decision, ROSTER_ROOT, LEAVES) == primitive


def test_verify_decision_rejects_another_root():
    motion, decision, _ = sealed()
    decision.sealed_root = ANOTHER_ROOT
    with pytest.raises(ProofError) as caught:
        _ = verify_decision(motion, decision, ROSTER_ROOT, LEAVES)
    assert caught.value.detail == "rebuilt and provided root do not match"


def test_verify_decision_rejects_another_signature():
    motion, decision, _ = sealed()
    decision.signature = ANOTHER_SIGNATURE
    with pytest.raises(ProofError) as caught:
        _ = verify_decision(motion, decision, ROSTER_ROOT, LEAVES)
    assert caught.value.detail == "could not verify decision digest signature"


def test_verify_commitment_returns_the_id():
    assert verify_commitment(ANCHOR, STORED) == STORED.id


def test_verify_roster_returns_the_units():
    assert verify_roster(MOTION, *POLICY, ANCHOR, TWO_UNITS) == dict(TWO_UNITS)


@pytest.mark.parametrize(
    ("anchor", "stored", "cls", "detail"),
    [
        (
            bytes(32),
            None,
            RosterNotAnchored,
            "no_roster_commitment",
        ),
        (
            ANCHOR,
            None,
            ProofError,
            "no_roster_row",
        ),
        (
            ANCHOR,
            RosterCommitment(
                id=uuid.UUID("75cf1fa6-70c6-4e53-8157-c31c24b97b80"),
                merkle_root=ANOTHER_ROOT,
            ),
            ProofError,
            "stored_anchor_disagrees",
        ),
    ],
    ids=["no_anchor", "no_row", "stored"],
)
def test_verify_commitment_rejects(
    anchor: bytes, stored: RosterCommitment | None, cls: type[ProofError], detail: str
):
    with pytest.raises(ProofError) as caught:
        _ = verify_commitment(anchor, stored)
    assert caught.type is cls
    assert caught.value.detail == detail


@pytest.mark.parametrize(
    ("entries", "cls", "detail"),
    [
        (
            [(UNIT_A, Decimal("1.0000")), (UNIT_A, Decimal("2.0000"))],
            ProofError,
            "roster_weights_disagree",
        ),
        (
            [(UNIT_A, Decimal("1.0000"))],
            RosterDiverged,
            "roster_diverged_from_anchor",
        ),
    ],
    ids=["weights", "diverged"],
)
def test_verify_roster_rejects(
    entries: Iterable[tuple[uuid.UUID, Decimal]],
    cls: type[ProofError],
    detail: str,
):
    with pytest.raises(ProofError) as caught:
        _ = verify_roster(MOTION, *POLICY, ANCHOR, entries)
    assert caught.type is cls
    assert caught.value.detail == detail
