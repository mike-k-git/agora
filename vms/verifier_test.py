# tests/verifier_test.py
import pytest

from tests.vectors import VECTORS, VectorsVerifyInclusion
from verifier import fold_path


@pytest.mark.parametrize("v", VECTORS["verify_inclusion"])
def test_fold_reproduces_root(v: VectorsVerifyInclusion):
    got = fold_path(
        bytes.fromhex(v["leaf_hex"]),
        v["leaf_index"],
        v["leaf_count"],
        [bytes.fromhex(p) for p in v["path"]],
    )
    assert got == bytes.fromhex(v["root_hex"])


def test_tampered_path_fails():
    v = VECTORS["verify_inclusion"][1]  # index 0, full-depth path
    bad = [bytes.fromhex(p) for p in v["path"]]
    bad[0] = bytes([bad[0][0] ^ 1]) + bad[0][1:]  # flip one byte
    assert fold_path(
        bytes.fromhex(v["leaf_hex"]), v["leaf_index"], v["leaf_count"], bad
    ) != bytes.fromhex(v["root_hex"])
