from eth_account import Account
from eth_account.messages import encode_defunct


def sign(root: bytes, anchoring_wallet_key: str) -> bytes:
    msg = encode_defunct(root)
    signed = Account.sign_message(msg, private_key=anchoring_wallet_key)
    return signed.signature
