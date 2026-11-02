from hashlib import sha256


def rebuild_roster_leaf(motion_id: str, unit_id: str, weight_str: str) -> bytes:
    return sha256(
        b"\x02" + motion_id.encode() + unit_id.encode() + weight_str.encode()
    ).digest()


def rebuild_policy_leaf(
    motion_id: str, threshold: str, quorum_basis: str, quorum_threshold: str
) -> bytes:
    return sha256(
        b"\x03"
        + motion_id.encode()
        + threshold.encode()
        + quorum_basis.encode()
        + quorum_threshold.encode()
    ).digest()
