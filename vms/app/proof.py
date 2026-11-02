import uuid
from collections.abc import Iterable
from decimal import Decimal

from app.merkle import merkle_root, policy_leaf, roster_leaf
from app.models import QuorumBasis
from app.outcome import collapse


class ProofError(Exception):
    detail: str

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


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
