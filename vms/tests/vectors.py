import json
from pathlib import Path
from typing import TypedDict, cast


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


class Vectors(TypedDict):
    commitment: list[VectorsCommitment]
    node: list[VectorsNode]
    ballot_leaf: list[VectorsBallotLeaf]
    roster_leaf: list[VectorsRosterLeaf]
    merkle_root: list[VectorsMerkleRoot]
    verify_inclusion: list[VectorsVerifyInclusion]


VECTORS = cast(
    Vectors,
    json.loads((Path(__file__).parent / "vectors/leaf_vectors.json").read_text()),
)
