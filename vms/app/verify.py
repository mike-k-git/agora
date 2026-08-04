from fastapi import HTTPException, status

from app.merkle import merkle_root


def verify_root(leaves: list[bytes], root: str):
    if merkle_root(leaves) != bytes.fromhex(root):
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="rebuilt and provided root do not match",
        )
