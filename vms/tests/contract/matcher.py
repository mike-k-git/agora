import re

from pydantic import JsonValue


def mismatch(expected: JsonValue, actual: JsonValue, at: str = "$") -> str | None:
    if (
        isinstance(expected, dict)
        and expected.keys() == {"$match"}
        and isinstance(expected["$match"], str)
    ):
        if isinstance(actual, str) and re.fullmatch(expected["$match"], actual):
            return None
        return at

    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return at
        if expected.keys() != actual.keys():
            return at
        for k in expected:
            found = mismatch(expected[k], actual[k], f"{at}.{k}")
            if found is not None:
                return found
        return None

    if isinstance(expected, list):
        if not isinstance(actual, list):
            return at
        if len(expected) != len(actual):
            return at
        for i, (e, a) in enumerate(zip(expected, actual, strict=True)):
            found = mismatch(e, a, f"{at}[{i}]")
            if found is not None:
                return found
        return None

    if type(expected) is not type(actual):
        return at
    if expected != actual:
        return at
    return None
