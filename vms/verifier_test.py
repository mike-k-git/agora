import json
import secrets
from copy import deepcopy
from decimal import Decimal
from pathlib import Path
from typing import cast, get_args

import pytest

from app.merkle import canonical_decimal
from app.models import Choice, Outcome, QuorumBasis
from tests.payloads import (
    ChoiceResponseBody,
    OutcomeResponseBody,
    QuorumBasisResponseBody,
    ReceiptResponseBody,
    SignedDecisionResponseBody,
)
from tests.shell import needs_shell, run_python_verifier, run_shell_verifier
from tests.vectors import (
    DIGEST_VECTORS,
    VECTORS,
    DigestVectorsDecision,
    DigestVectorsRejected,
    VectorsBallotLeaf,
    VectorsCommitment,
    VectorsVerifyInclusion,
)
from verifier import (
    CHOICES,
    OUTCOMES,
    QUORUM_BASIS,
    ballot_leaf,
    commitment,
    fold_path,
    rebuild_digest,
    scaled,
)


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


def receipt_for(r: DigestVectorsDecision) -> ReceiptResponseBody:
    return ReceiptResponseBody(
        motion_id=r["motion_id"],
        unit_id="4d28da18-876e-4bb2-8bc0-234ce5f6a138",
        choice="yes",
        weight="1.0000",
        salt=secrets.token_bytes(32).hex(),
        leaf_index=0,
        leaf_count=1,
        merkle_path=[],
        signed_decision=SignedDecisionResponseBody(
            primitive=secrets.token_bytes(32).hex(),
            signature=secrets.token_bytes(32).hex(),
            preimage_version=r["preimage_version"],
        ),
        sealed_root=r["sealed_root"],
        roster_root=r["roster_root"],
        threshold=r["threshold"],
        quorum_basis=cast(QuorumBasisResponseBody, r["quorum_basis"]),
        quorum_threshold=r["quorum_threshold"],
        tally_yes=r["tally_yes"],
        tally_no=r["tally_no"],
        quorum_met=r["quorum_met"],
        outcome=cast(OutcomeResponseBody, r["outcome"]),
    )


@pytest.mark.parametrize("r", DIGEST_VECTORS["decision_digest"])
def test_rebuild_digest(r: DigestVectorsDecision):
    assert rebuild_digest(receipt_for(r)) == bytes.fromhex(r["expected_hex"])


@pytest.mark.parametrize(
    "bad",
    [
        "250.00",
        "25000",
        "25.000",
        "+25000",
        "2_5000",
        "2.5000junk",
        "\u0662.\u0665\u0660\u0660\u0660",
    ],
)
def test_verifier_does_not_accept_malformed_decimals(bad: str):
    rec = deepcopy(DIGEST_VECTORS["decision_digest"][0])
    rec["tally_yes"] = bad
    with pytest.raises(ValueError):
        _ = rebuild_digest(receipt_for(rec))


def receipt_with_flag(
    r: ReceiptResponseBody, quorum_met: object
) -> ReceiptResponseBody:
    return {**r, "quorum_met": cast(bool, quorum_met)}


@pytest.mark.parametrize(
    "bad",
    [
        0,
        1,
        {},
        [],
        None,
        "false",
    ],
)
def test_verifier_does_not_accept_malformed_quorum_met(bad: object):
    rec = deepcopy(DIGEST_VECTORS["decision_digest"][0])
    r = receipt_for(rec)
    with pytest.raises(ValueError):
        _ = rebuild_digest(receipt_with_flag(r, bad))


def test_both_bools_reach_distinct_digest():
    rec = deepcopy(DIGEST_VECTORS["decision_digest"][0])
    r = receipt_for(rec)
    d1 = rebuild_digest(r)
    rec["quorum_met"] = not rec["quorum_met"]
    assert d1 != rebuild_digest(receipt_for(rec))


def test_the_uint64_ceiling_is_exclusive():
    rec = receipt_for(deepcopy(DIGEST_VECTORS["decision_digest"][0]))
    rec["tally_yes"] = "1844674407370955.1615"
    assert len(rebuild_digest(rec)) == 32

    rec["tally_yes"] = "1844674407370955.1616"
    with pytest.raises(ValueError):
        _ = rebuild_digest(rec)


def test_the_uint16_ceiling_is_exclusive():
    rec = receipt_for(deepcopy(DIGEST_VECTORS["decision_digest"][0]))
    rec["signed_decision"]["preimage_version"] = 65536
    with pytest.raises(ValueError):
        _ = rebuild_digest(rec)

    rec["signed_decision"]["preimage_version"] = -1
    with pytest.raises(ValueError):
        _ = rebuild_digest(rec)

    rec["signed_decision"]["preimage_version"] = True
    with pytest.raises(ValueError):
        _ = rebuild_digest(rec)

    rec["signed_decision"]["preimage_version"] = 65535
    assert len(rebuild_digest(rec)) == 32


LEAF = bytes(32)
SIBLING = bytes([0xFF]) * 32


@pytest.mark.parametrize(
    "leaf_index, leaf_count, path",
    [
        (0, 0, []),
        (1, 1, []),
        (-1, 2, [SIBLING]),
        (0, 2, []),
        (2, 3, []),
        (0, 3, [SIBLING]),
        (0, 1, [SIBLING]),
    ],
    ids=[
        "count below one",
        "index equals count",
        "negative index",
        "path too short",
        "valid index, short path",
        "path one short at depth two",
        "path too long",
    ],
)
def test_fold_rejects_a_malformed_position(
    leaf_index: int, leaf_count: int, path: list[bytes]
):
    with pytest.raises(ValueError):
        _ = fold_path(LEAF, leaf_index, leaf_count, path)


@needs_shell
@pytest.mark.parametrize(
    "leaf_index, leaf_count, path, expected",
    [
        (0, 0, [], b"leaf index is >= leaf count\n"),
        (1, 1, [], b"leaf index is >= leaf count\n"),
        (-1, 2, [SIBLING], b"malformed leaf index or count\n"),
        (0, 2, [], b"merkle path length does not match the tree\n"),
        (2, 3, [], b"merkle path length does not match the tree\n"),
        (0, 3, [SIBLING], b"merkle path length does not match the tree\n"),
        (0, 1, [SIBLING], b"merkle path length does not match the tree\n"),
    ],
    ids=[
        "count below one",
        "index equals count",
        "negative index",
        "path too short",
        "valid index, short path",
        "path one short at depth two",
        "path too long",
    ],
)
async def test_shell_fold_rejects_a_malformed_position(
    leaf_index: int, leaf_count: int, path: list[bytes], expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    v["leaf_count"] = leaf_count
    v["leaf_index"] = leaf_index
    v["merkle_path"] = [p.hex() for p in path]
    out, err, code = await run_shell_verifier(json.dumps(v))
    assert out == b""
    assert err == expected
    assert code == 1


def receipt_with_version(r: ReceiptResponseBody, version: object) -> str:
    return json.dumps(
        {**r, "signed_decision": {**r["signed_decision"], "preimage_version": version}}
    )


@needs_shell
@pytest.mark.parametrize(
    "version, expected",
    [
        ("010", b"malformed preimage version\n"),
        ("0x10", b"malformed preimage version\n"),
        ("-1", b"malformed preimage version\n"),
        ("65536", b"preimage version out of range\n"),
        ("123456", b"preimage version exceeds maximum length\n"),
    ],
)
async def test_shell_verifier_rejects_malformed_preimage_version(
    version: str, expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    malformed = receipt_with_version(v, version)
    out, err, code = await run_shell_verifier(malformed)
    assert out == b""
    assert err == expected
    assert code == 1


def receipt_with_quorum_met(r: ReceiptResponseBody, quorum_met: object) -> str:
    return json.dumps({**r, "quorum_met": quorum_met})


@needs_shell
@pytest.mark.parametrize(
    "quorum_met, expected",
    [
        ("0", b"'quorum_met' is not a boolean\n"),
        ("1", b"'quorum_met' is not a boolean\n"),
        ("[]", b"'quorum_met' is not a boolean\n"),
        ("{}", b"'quorum_met' is not a boolean\n"),
        ('"false"', b"'quorum_met' is not a boolean\n"),
        ('"true"', b"'quorum_met' is not a boolean\n"),
    ],
)
async def test_shell_verifier_rejects_malformed_quorum_met(
    quorum_met: str, expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    malformed = receipt_with_quorum_met(v, quorum_met)
    out, err, code = await run_shell_verifier(malformed)
    assert out == b""
    assert err == expected
    assert code == 1


def receipt_with_path(r: ReceiptResponseBody, merkle_path: object) -> str:
    return json.dumps({**r, "merkle_path": merkle_path})


@needs_shell
@pytest.mark.parametrize(
    "merkle_path, expected",
    [
        ("abc", b"'merkle_path' is not an array\n"),
        ("123", b"'merkle_path' is not an array\n"),
        ("{}", b"'merkle_path' is not an array\n"),
        (["abc"], b"malformed merkle path element\n"),
        (["zz…"], b"malformed merkle path element\n"),
    ],
)
async def test_shell_verifier_rejects_malformed_merkle_path(
    merkle_path: object, expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    malformed = receipt_with_path(v, merkle_path)
    out, err, code = await run_shell_verifier(malformed)
    assert out == b""
    assert err == expected
    assert code == 1


def receipt_with_primitive(r: ReceiptResponseBody, primitive: object) -> str:
    return json.dumps(
        {**r, "signed_decision": {**r["signed_decision"], "primitive": primitive}}
    )


@needs_shell
@pytest.mark.parametrize(
    "merkle_path, expected",
    [
        ("abc", b"malformed hex digest\n"),
        ("", b"'primitive' is empty\n"),
        ("a" * 63, b"malformed hex digest\n"),
        ("a" * 65, b"malformed hex digest\n"),
        ("Z" * 64, b"malformed hex digest\n"),
    ],
)
async def test_shell_verifier_rejects_malformed_primitive(
    merkle_path: object, expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    malformed = receipt_with_primitive(v, merkle_path)
    out, err, code = await run_shell_verifier(malformed)
    assert out == b""
    assert err == expected
    assert code == 1


def receipt_with_roster_root(r: ReceiptResponseBody, roster_root: object) -> str:
    return json.dumps({**r, "roster_root": roster_root})


@needs_shell
@pytest.mark.parametrize(
    "merkle_path, expected",
    [
        ("abc", b"malformed hex digest\n"),
        ("", b"'roster_root' is empty\n"),
        ("a" * 63, b"malformed hex digest\n"),
        ("a" * 65, b"malformed hex digest\n"),
        ("Z" * 64, b"malformed hex digest\n"),
    ],
)
async def test_shell_verifier_rejects_malformed_roster_root(
    merkle_path: object, expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    malformed = receipt_with_roster_root(v, merkle_path)
    out, err, code = await run_shell_verifier(malformed)
    assert out == b""
    assert err == expected
    assert code == 1


def receipt_with_sealed_root(r: ReceiptResponseBody, sealed_root: object) -> str:
    return json.dumps({**r, "roster_root": sealed_root})


@needs_shell
@pytest.mark.parametrize(
    "merkle_path, expected",
    [
        ("abc", b"malformed hex digest\n"),
        ("", b"'roster_root' is empty\n"),
        ("a" * 63, b"malformed hex digest\n"),
        ("a" * 65, b"malformed hex digest\n"),
        ("Z" * 64, b"malformed hex digest\n"),
    ],
)
async def test_shell_verifier_rejects_malformed_sealed_root(
    merkle_path: object, expected: bytes
):
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    malformed = receipt_with_sealed_root(v, merkle_path)
    out, err, code = await run_shell_verifier(malformed)
    assert out == b""
    assert err == expected
    assert code == 1


ALL_EMPTY = b"""'motion_id' is empty
'unit_id' is empty
'choice' is empty
'weight' is empty
'salt' is empty
'leaf_index' is empty
'leaf_count' is empty
'primitive' is empty
'preimage_version' is empty
'sealed_root' is empty
'roster_root' is empty
'threshold' is empty
'quorum_basis' is empty
'quorum_threshold' is empty
'tally_yes' is empty
'tally_no' is empty
'outcome' is empty
"""


@needs_shell
@pytest.mark.parametrize(
    "receipt_json, expected",
    [
        ("", b"receipt is empty\n"),
        ("not json", b"receipt is not a JSON object\n"),
        ("[1,2,3]", b"receipt is not a JSON object\n"),
        ("null", ALL_EMPTY),
        ("{}", ALL_EMPTY),
    ],
    ids=[
        "empty",
        "not json",
        "not json (array)",
        "all empty (null)",
        "all empty (object)",
    ],
)
async def test_shell_verifier_rejects_malformed_receipt(
    receipt_json: str, expected: bytes
):
    out, err, code = await run_shell_verifier(receipt_json)
    assert out == b""
    assert err == expected
    assert code == 1


@needs_shell
async def test_shell_verifier_rejects_missing_key():
    v = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    v["roster_root"] = ""
    out, err, code = await run_shell_verifier(json.dumps(v))
    assert out == b""
    assert err == b"'roster_root' is empty\n"
    assert code == 1


def test_choice_declaration_does_not_drift():
    assert CHOICES == {c.value for c in Choice} == set(get_args(ChoiceResponseBody))


def test_quorum_basis_declaration_does_not_drift():
    assert (
        QUORUM_BASIS
        == {c.value for c in QuorumBasis}
        == set(get_args(QuorumBasisResponseBody))
    )


def test_outcome_declaration_does_not_drift():
    assert OUTCOMES == {c.value for c in Outcome} == set(get_args(OutcomeResponseBody))


REASONS = {1: "exactly 4 fractional digits", 3: r"exceeds 2\^64 limit"}


@pytest.mark.parametrize(
    "rejected_decimal",
    DIGEST_VECTORS["rejected_decimal"],
    ids=[
        f"rejected_decimal[{i}]"
        for i, _ in enumerate(DIGEST_VECTORS["rejected_decimal"])
    ],
)
def test_the_verifier_rejects_the_vector(rejected_decimal: DigestVectorsRejected):
    with pytest.raises(ValueError, match=REASONS[rejected_decimal["rule"]]):
        _ = scaled(rejected_decimal["value"])


@pytest.mark.parametrize(
    "row",
    VECTORS["ballot_leaf"],
    ids=[f"ballot_leaf[{i}]" for i, _ in enumerate(VECTORS["ballot_leaf"])],
)
def test_ballot_leaf_vectors(row: VectorsBallotLeaf):
    weight = canonical_decimal(Decimal(row["weight"]))
    got = ballot_leaf(
        row["motion_id"],
        bytes.fromhex(row["commitment_hex"]),
        row["choice"],
        weight,
    )
    assert got.hex() == row["expected_hex"]


@pytest.mark.parametrize(
    "row",
    VECTORS["commitment"],
    ids=[f"commitment[{i}]" for i, _ in enumerate(VECTORS["commitment"])],
)
def test_commitment_vector(row: VectorsCommitment):
    receipt = receipt_for(DIGEST_VECTORS["decision_digest"][0])
    receipt["unit_id"], receipt["salt"] = row["unit_id"], row["salt_hex"]
    assert commitment(receipt).hex() == row["expected_hex"]


EXAMPLE = Path(__file__).parent / "receipt-example.json"
# The EIP-55 form of the writer in docs/RUNBOOK.md, never the envelope's writer.
WRITER = "0xd5b953d7b4Dc5EEf1085C087D1Ca5A0282A57626"


async def test_example_receipt_verifies(tmp_path: Path) -> None:
    envelope = cast(dict[str, object], json.loads(EXAMPLE.read_text()))
    out, err, code = await run_python_verifier(
        json.dumps(envelope["receipt"]), tmp_path, "--signer", WRITER
    )
    assert (
        out
        == b"PASS -- Sealed root match\nPASS -- Digest match\nPASS -- Signature match\n"
    )
    assert err == b""
    assert code == 0
