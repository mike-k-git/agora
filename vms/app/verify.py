from app.merkle import merkle_root


def verify_root(leaves: list[bytes], root: str) -> bool:
    return merkle_root(leaves) == bytes.fromhex(root)
