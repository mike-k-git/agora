import uuid
from decimal import Decimal
from enum import StrEnum
from hashlib import sha256
from typing import cast

from eth_abi.abi import encode
from eth_account import Account
from eth_account.datastructures import SignedMessage
from eth_account.messages import SignableMessage, encode_defunct

from app.chain import Kind, to_subject_id
from app.merkle import DECIMAL_QUANT
from app.models import Outcome, QuorumBasis

PREIMAGE_VERSION = 1

ROSTER_TYPES = ("bytes32", "uint8", "uint16", "bytes32")
DECISION_TYPES = (
    "bytes32",
    "uint8",
    "uint16",
    "bytes32",
    "bytes32",
    "uint64",
    "bytes32",
    "uint64",
    "uint64",
    "uint64",
    "bool",
    "bytes32",
)


def word(value: str) -> bytes:
    return value.encode().ljust(32, b"\x00")


def validate_enum_member_length[E: StrEnum](e: type[E]) -> None:
    for m in e:
        length = len(m.encode())
        if length > 32:
            raise ValueError(
                f"'{e.__name__}:{m.name}' is longer ({length} bytes) than 32 bytes"
            )


validate_enum_member_length(Outcome)
validate_enum_member_length(QuorumBasis)


def scaled(value: Decimal) -> int:
    return int(value.quantize(DECIMAL_QUANT).scaleb(4))


def roster_digest(
    motion_id: uuid.UUID,
    kind: Kind,
    preimage_version: int,
    roster_root: bytes,
) -> bytes:
    if len(roster_root) != 32:
        raise ValueError(f"roster root '{roster_root}' length is not equal 32 bytes")
    values = (to_subject_id(motion_id), kind, preimage_version, roster_root)
    encoded_values = encode(ROSTER_TYPES, values)
    return sha256(encoded_values).digest()


def decision_digest(
    motion_id: uuid.UUID,
    kind: Kind,
    preimage_version: int,
    roster_root: bytes,
    sealed_root: bytes,
    threshold: Decimal,
    quorum_basis: QuorumBasis,
    quorum_threshold: Decimal,
    tally_yes: Decimal,
    tally_no: Decimal,
    quorum_met: bool,
    outcome: Outcome,
) -> bytes:
    if len(roster_root) != 32:
        raise ValueError(f"roster root '{roster_root}' length is not equal 32 bytes")
    if len(sealed_root) != 32:
        raise ValueError(f"sealed root '{sealed_root}' length is not equal 32 bytes")
    values = (
        to_subject_id(motion_id),
        kind,
        preimage_version,
        roster_root,
        sealed_root,
        scaled(threshold),
        word(quorum_basis),
        scaled(quorum_threshold),
        scaled(tally_yes),
        scaled(tally_no),
        quorum_met,
        word(outcome),
    )
    encoded_values = encode(DECISION_TYPES, values)
    return sha256(encoded_values).digest()


def sign(primitive: bytes, anchoring_wallet_key: str) -> bytes:
    msg: SignableMessage = encode_defunct(primitive)
    signed = cast(
        SignedMessage, Account.sign_message(msg, private_key=anchoring_wallet_key)
    )
    return signed.signature
