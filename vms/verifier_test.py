# tests/verifier_test.py
import json
from pathlib import Path

import pytest

from verifier import fold_path

VECTORS = json.loads(
    (Path(__file__).cwd() / "tests/vectors/leaf_vectors.json").read_text()
)["verify_inclusion"]


@pytest.mark.parametrize("v", VECTORS)
def test_fold_reproduces_root(v):
    got = fold_path(
        bytes.fromhex(v["leaf_hex"]),
        v["leaf_index"],
        v["leaf_count"],
        [bytes.fromhex(p) for p in v["path"]],
    )
    assert got == bytes.fromhex(v["root_hex"])


def test_tampered_path_fails():
    v = VECTORS[1]  # index 0, full-depth path
    bad = [bytes.fromhex(p) for p in v["path"]]
    bad[0] = bytes([bad[0][0] ^ 1]) + bad[0][1:]  # flip one byte
    assert fold_path(
        bytes.fromhex(v["leaf_hex"]), v["leaf_index"], v["leaf_count"], bad
    ) != bytes.fromhex(v["root_hex"])
