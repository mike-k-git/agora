import uuid

import pytest

from app.main import app
from tests.auth_helpers import bearer, service_token
from tests.merkle_helpers import (
    node,
    rebuild_roster_leaf,
)


@pytest.mark.parametrize(
    ("field_path", "value", "expected_status", "expected_type"),
    [
        ("weight", "-1", 422, "greater_than"),
        ("weight", "0", 422, "greater_than"),
        ("weight", "0.00005", 422, "decimal_max_places"),
        ("weight", "1234567.8901", 422, "decimal_max_digits"),
        ("threshold", "0", 422, "greater_than"),
        ("threshold", "1.0001", 422, "less_than_equal"),
        ("quorum_threshold", "-0.0001", 422, "greater_than_equal"),
        ("quorum_threshold", "1.0001", 422, "less_than_equal"),
        ("quorum_threshold", "0", 200, ""),
    ],
    ids=[
        "weight-negative",
        "weight-zero",
        "weight-too-many-decimals",
        "weight-too-many-digits",
        "threshold-zero",
        "threshold-gt-1",
        "quorum_threshold-negative",
        "quorum_threshold-gt-1",
        "quorum_threshold-zero-valid",
    ],
)
async def test_numeric_constraints_on_open(
    client, field_path, value, expected_status, expected_type, chain, auth_keys
):

    payload = {
        "id": f"{uuid.uuid4()!s}",
        "quorum_basis": "headcount",
        "quorum_threshold": value if field_path == "quorum_threshold" else "0.5",
        "threshold": value if field_path == "threshold" else "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{uuid.uuid4()!s}",
                "weight": value if field_path == "weight" else "2.5",
            }
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )

    assert open_motion.status_code == expected_status
    if expected_status != 200:
        assert open_motion.json()["detail"][0]["type"] == expected_type


@pytest.mark.parametrize(
    ("weight"),
    [("3.3"), ("3.3333"), ("100000"), ("100000.3333")],
    ids=["one-decimal", "four-decimal", "six-integer", "six-integer-four-decimal"],
)
async def test_roster_verifies_against_anchored_root(client, weight, chain, auth_keys):
    motion_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    unit_id2 = uuid.uuid4()
    payload = {
        "id": f"{motion_id!s}",
        "quorum_basis": "headcount",
        "quorum_threshold": "0.5",
        "threshold": "0.5",
        "roster": [
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id!s}",
                "weight": weight,
            },
            {
                "user_id": f"{uuid.uuid4()!s}",
                "unit_id": f"{unit_id2!s}",
                "weight": weight,
            },
        ],
    }

    open_motion = await client.post(
        "/motions/open", json=payload, headers=bearer(service_token())
    )
    assert open_motion.status_code == 200

    roster = await client.get(
        f"/motions/{motion_id!s}/roster", headers=bearer(service_token())
    )

    assert roster.status_code == 200

    leaves = sorted(
        rebuild_roster_leaf(str(motion_id), str(entry["unit_id"]), entry["weight"])
        for entry in roster.json()["entries"]
    )

    anchored_root = await app.state.contract.functions.commitments(
        motion_id.bytes.ljust(32, b"\x00"), 0
    ).call()

    assert len(leaves) == 2
    assert node(leaves[0], leaves[1]) == anchored_root
