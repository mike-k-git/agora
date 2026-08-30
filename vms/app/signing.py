from typing import cast

from eth_account import Account
from eth_account.datastructures import SignedMessage
from eth_account.messages import SignableMessage, encode_defunct


def sign(root: bytes, anchoring_wallet_key: str) -> bytes:
    msg: SignableMessage = encode_defunct(root)
    signed = cast(
        SignedMessage, Account.sign_message(msg, private_key=anchoring_wallet_key)
    )
    return signed.signature
