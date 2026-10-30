import shutil
import subprocess
from subprocess import CompletedProcess

import pytest
from pydantic import JsonValue, TypeAdapter

from tests.vectors import DIGEST_VECTORS, VECTORS_DIR, DigestVectorsRejected

TOOLS = ("bash", "xxd", "sha256sum", "grep", "cast")


def test_the_oracle_tools_are_in_the_image():
    missing = [t for t in TOOLS if shutil.which(t) is None]
    assert missing == []


RAW = {
    name: TypeAdapter(dict[str, list[dict[str, JsonValue]]]).validate_json(
        (VECTORS_DIR / name).read_bytes()
    )
    for name in ("leaf_vectors.json", "digest_vectors.json")
}

PAIRS = {
    "roster_digest": [("oracle", "expected_hex"), ("cast", "expected_hex")],
    "decision_digest": [("oracle", "expected_hex"), ("cast", "expected_hex")],
    "verify_inclusion": [("oracle", "root_hex")],
    "signature": [("oracle", "signature_hex"), ("signer_oracle", "signer")],
}

REJECTED = {"rejected_decimal"}


def oracle_cases() -> tuple[list[tuple[str, str]], list[str]]:
    cases: list[tuple[str, str]] = []
    ids: list[str] = []
    for keys in RAW.values():
        for key, rows in keys.items():
            if key in REJECTED:
                continue
            for i, row in enumerate(rows):
                for cmd_field, expected_field in PAIRS.get(
                    key, [("oracle", "expected_hex")]
                ):
                    if cmd_field in row:
                        cases.append((str(row[cmd_field]), str(row[expected_field])))
                        ids.append(f"{key}[{i}].{cmd_field}")
    return cases, ids


CASES, IDS = oracle_cases()


def run(command: str) -> CompletedProcess[str]:
    return subprocess.run(
        ["bash", "-c", command], capture_output=True, text=True, timeout=10, check=False
    )


@pytest.mark.parametrize(("command", "expected"), CASES, ids=IDS)
def test_the_oracle_gives_the_expected_value(command: str, expected: str):
    result = run(command)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == expected


def test_every_accepted_vector_has_an_oracle():
    missing = [
        f"{key}[{i}]"
        for keys in RAW.values()
        for key, values in keys.items()
        if key not in REJECTED
        for i, value in enumerate(values)
        if "oracle" not in value
    ]
    assert missing == []


@pytest.mark.parametrize(
    "rejected_decimal",
    DIGEST_VECTORS["rejected_decimal"],
    ids=[
        f"rejected_decimal[{i}]"
        for i, _ in enumerate(DIGEST_VECTORS["rejected_decimal"])
    ],
)
def test_the_oracle_rejects_the_value(rejected_decimal: DigestVectorsRejected):
    result = run(rejected_decimal["oracle"])
    assert result.returncode == 1, result.stderr
