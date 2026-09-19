from enum import StrEnum

import pytest

from app.signing import validate_enum_member_length


class LongASCII(StrEnum):
    m = "a" * 33


class LongUTF8(StrEnum):
    m = "é" * 17


class MaxValid(StrEnum):
    m = "a" * 32


def test_validation_raises_for_too_long_enum_members():
    with pytest.raises(
        ValueError, match=r"'LongASCII:m' is longer \(33 bytes\) than 32 bytes"
    ):
        validate_enum_member_length(LongASCII)

    with pytest.raises(
        ValueError, match=r"'LongUTF8:m' is longer \(34 bytes\) than 32 bytes"
    ):
        validate_enum_member_length(LongUTF8)


def test_validation_passes_for_max_length_enum_members():
    validate_enum_member_length(MaxValid)
