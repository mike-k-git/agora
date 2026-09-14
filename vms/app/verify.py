from typing import cast

from eth_account import Account
from eth_account.messages import encode_defunct
from eth_typing import ChecksumAddress

from app.merkle import merkle_root


def verify_root(leaves: list[bytes], root: str) -> bool:
    return merkle_root(leaves) == bytes.fromhex(root)


def verify_signature(
    primitive: bytes, signature: bytes, expected_address: ChecksumAddress
) -> bool:
    msg = encode_defunct(primitive)
    try:
        recovered_address = cast(
            ChecksumAddress, Account.recover_message(msg, signature=signature)
        )
    except Exception:
        return False
    return recovered_address == expected_address
