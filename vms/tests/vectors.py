import json
from typing import TypedDict, cast

from tests.contract.paths import FIXTURES


class VectorsCommitment(TypedDict):
    unit_id: str
    salt_hex: str
    expected_hex: str
    oracle: str


class VectorsNode(TypedDict):
    left_hex: str
    right_hex: str
    expected_hex: str
    oracle: str


class VectorsBallotLeaf(TypedDict):
    motion_id: str
    commitment_hex: str
    choice: str
    weight: str
    expected_hex: str
    oracle: str


class VectorsRosterLeaf(TypedDict):
    motion_id: str
    unit_id: str
    weight: str
    expected_hex: str
    oracle: str


class VectorsPolicyLeaf(TypedDict):
    motion_id: str
    threshold: str
    quorum_basis: str
    quorum_threshold: str
    expected_hex: str
    oracle: str


class VectorsMerkleRoot(TypedDict):
    leaves: list[str]
    expected_hex: str
    oracle: str


class VectorsVerifyInclusion(TypedDict):
    sorted_leaves: list[str]
    leaf_index: int
    leaf_count: int
    leaf_hex: str
    path: list[str]
    root_hex: str
    oracle: str


class Vectors(TypedDict):
    commitment: list[VectorsCommitment]
    node: list[VectorsNode]
    ballot_leaf: list[VectorsBallotLeaf]
    roster_leaf: list[VectorsRosterLeaf]
    policy_leaf: list[VectorsPolicyLeaf]
    merkle_root: list[VectorsMerkleRoot]
    verify_inclusion: list[VectorsVerifyInclusion]


class DigestVectorsRoster(TypedDict):
    motion_id: str
    kind: int
    preimage_version: int
    roster_root: str
    expected_hex: str
    cast: str
    oracle: str


class DigestVectorsDecision(TypedDict):
    motion_id: str
    kind: int
    preimage_version: int
    roster_root: str
    sealed_root: str
    threshold: str
    quorum_basis: str
    quorum_threshold: str
    tally_yes: str
    tally_no: str
    quorum_met: bool
    outcome: str
    expected_hex: str
    cast: str
    oracle: str


class DigestVectorsSignature(TypedDict):
    digest_hex: str
    private_key: str
    signer: str
    signature_hex: str
    oracle: str
    signer_oracle: str


class DigestVectorsRejected(TypedDict):
    value: str
    rule: int
    oracle: str


class DigestVectors(TypedDict):
    roster_digest: list[DigestVectorsRoster]
    decision_digest: list[DigestVectorsDecision]
    signature: list[DigestVectorsSignature]
    rejected_decimal: list[DigestVectorsRejected]


VECTORS_DIR = FIXTURES / "vectors"

VECTORS = cast(
    Vectors,
    json.loads((VECTORS_DIR / "leaf_vectors.json").read_text()),
)

DIGEST_VECTORS = cast(
    DigestVectors,
    json.loads((VECTORS_DIR / "digest_vectors.json").read_text()),
)
