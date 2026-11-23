import uuid
from collections.abc import Iterable
from decimal import Decimal

from app import chain
from app.config import settings
from app.merkle import merkle_root, policy_leaf, roster_leaf
from app.models import Decision, Motion, QuorumBasis, RosterCommitment
from app.outcome import collapse
from app.signing import decision_digest
from app.verify import verify_root, verify_signature


class ProofError(Exception):
    detail: str

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


class RosterNotAnchored(ProofError): ...


class RosterDiverged(ProofError): ...


def verify_commitment(
    roster_anchor: bytes, stored: RosterCommitment | None
) -> uuid.UUID:
    if roster_anchor == bytes(32):
        raise RosterNotAnchored("no_roster_commitment")
    if stored is None:
        raise ProofError("no_roster_row")
    if bytes.fromhex(stored.merkle_root) != roster_anchor:
        raise ProofError("stored_anchor_disagrees")
    return stored.id


def verify_roster(
    motion_id: uuid.UUID,
    threshold: Decimal,
    quorum_basis: QuorumBasis,
    quorum_threshold: Decimal,
    roster_anchor: bytes,
    entries: Iterable[tuple[uuid.UUID, Decimal]],
) -> dict[uuid.UUID, Decimal]:
    units, root = roster_tree(
        motion_id,
        entries,
        threshold,
        quorum_basis,
        quorum_threshold,
    )
    if root != roster_anchor:
        raise RosterDiverged("roster_diverged_from_anchor")
    return units


def roster_tree(
    motion_id: uuid.UUID,
    entries: Iterable[tuple[uuid.UUID, Decimal]],
    threshold: Decimal,
    quorum_basis: QuorumBasis,
    quorum_threshold: Decimal,
) -> tuple[dict[uuid.UUID, Decimal], bytes]:
    try:
        units = collapse(entries)
    except ValueError as exc:
        raise ProofError("roster_weights_disagree") from exc
    leaves: list[bytes] = [
        roster_leaf(motion_id, unit_id, weight) for unit_id, weight in units.items()
    ]
    leaves.append(policy_leaf(motion_id, threshold, quorum_basis, quorum_threshold))
    return units, merkle_root(leaves)


def verify_decision(
    motion: Motion, decision: Decision, roster_root: str, leaves: list[bytes]
) -> bytes:
    if not verify_root(leaves, decision.sealed_root):
        raise ProofError("rebuilt and provided root do not match")
    primitive = decision_digest(
        motion.id,
        chain.Kind.SEALED_ROOT,
        decision.preimage_version,
        bytes.fromhex(roster_root),
        bytes.fromhex(decision.sealed_root),
        motion.threshold,
        motion.quorum_basis,
        motion.quorum_threshold,
        decision.tally_yes,
        decision.tally_no,
        decision.quorum_met,
        decision.outcome,
    )
    if not verify_signature(
        primitive,
        bytes.fromhex(decision.signature),
        chain.writer_address(settings.anchor_wallet_private_key),
    ):
        raise ProofError("could not verify decision digest signature")
    return primitive
