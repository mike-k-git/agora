import json
import uuid
from pathlib import Path
from typing import cast

import pytest
from jwt.exceptions import InvalidSignatureError
from pydantic import JsonValue, ValidationError

from app.auth import verify_token
from tests.auth_helpers import ERASURE_PRIVATE_KEY, SERVICE_PRIVATE_KEY, public_key
from tests.contract.loader import (
    auth_headers,
    case_files,
    case_id,
    load_case,
    load_token,
    open_body,
    resolve_body,
    with_motion_id,
)
from tests.contract.matcher import mismatch
from tests.contract.models import Auth, Case
from tests.contract.paths import FIXTURES

CASE_FILES = case_files()

NEW_MOTION_ID = uuid.UUID("be93fa6d-1641-46ca-9e7e-2f685991fc32")

FIXTURE_MOTION_ID = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e"
_REQUEST: dict[str, JsonValue] = {
    "method": "POST",
    "path": f"/motions/{FIXTURE_MOTION_ID}/cancel",
    "auth": "service",
}


def _case(request: dict[str, JsonValue]) -> dict[str, JsonValue]:
    return {
        "$schema": "../case.schema.json",
        "case": "204-cancelled",
        "state": "opened",
        "request": request,
        "response": {"status": 204, "body": None},
        "core": "success",
    }


@pytest.mark.parametrize("path", CASE_FILES, ids=[case_id(p) for p in CASE_FILES])
def test_case_file_parses(path: Path):
    _ = load_case(path)


def test_service_token_parses():
    _ = load_token("service")


def test_erasure_token_parses():
    _ = load_token("erasure")


def test_two_scalars_match():
    assert mismatch(1, 1) is None


def test_two_nested_dicts_match():
    assert mismatch({"p": {"c": 1}}, {"p": {"c": 1}}) is None


def test_two_scalars_mismatch():
    assert mismatch(1, 2) == "$"


def test_bool_and_int_mismatch():
    assert mismatch(True, 1) == "$"


def test_extra_key_mismatch():
    assert mismatch({"p": {"c1": 1}}, {"p": {"c1": 1, "c2": 2}}) == "$.p"


def test_missing_key_mismatch():
    assert mismatch({"p": {"c1": 1, "c2": 2}}, {"p": {"c1": 1}}) == "$.p"


def test_list_of_different_length_mismatch():
    assert mismatch({"p": {"c": [1, 2, 3]}}, {"p": {"c": [1, 2]}}) == "$.p.c"


def test_64_hex_match():
    assert mismatch({"$match": "^[0-9a-f]{64}$"}, "ab" * 32) is None


def test_0x_mismatch():
    assert mismatch({"$match": "^[0-9a-f]{64}$"}, "0x" + "ab" * 32) == "$"


def test_number_mismatch():
    assert mismatch({"$match": "^[0-9a-f]{64}$"}, 111) == "$"


def test_resolve_body():
    case = load_case(FIXTURES / "motions-open/422-weight-mismatch.json")
    body = resolve_body(
        case,
        FIXTURES / "motions-open",
        NEW_MOTION_ID,
    )
    assert body is not None
    assert case.request.body is not None
    assert body["roster"] == case.request.body["roster"]
    assert body["threshold"] == "0.5000"
    assert body["id"] == str(NEW_MOTION_ID)
    assert "$ref" not in body
    assert "$ref" in case.request.body


def test_resolve_body_of_204_erased_does_not_hold_id():
    case = load_case(FIXTURES / "account-erasures/204-erased.json")
    body = resolve_body(case, FIXTURES / "account-erasures", NEW_MOTION_ID)
    assert body is not None
    assert "id" not in body


def test_service_auth_verifies():
    template = load_token("service")
    token = auth_headers(Auth.SERVICE)["Authorization"].removeprefix("Bearer ")
    claims = verify_token(
        token,
        public_key(SERVICE_PRIVATE_KEY),
        audience=template.claims.aud,
        issuer=template.claims.iss,
        typ=template.header.typ,
    )
    assert claims["sub"] == template.claims.sub


def test_erasure_auth_verifies():
    template = load_token("erasure")
    token = auth_headers(Auth.ERASURE)["Authorization"].removeprefix("Bearer ")
    claims = verify_token(
        token,
        public_key(ERASURE_PRIVATE_KEY),
        audience=template.claims.aud,
        issuer=template.claims.iss,
        typ=template.header.typ,
    )
    assert claims["sub"] == template.claims.sub


def test_unknown_key_service_auth_fails_to_verify():
    template = load_token("service")
    token = auth_headers(Auth.SERVICE_UNKNOWN_KEY)["Authorization"].removeprefix(
        "Bearer "
    )
    with pytest.raises(InvalidSignatureError):
        _ = verify_token(
            token,
            public_key(SERVICE_PRIVATE_KEY),
            audience=template.claims.aud,
            issuer=template.claims.iss,
            typ=template.header.typ,
        )


def test_unknown_key_erasure_auth_fails_to_verify():
    template = load_token("erasure")
    token = auth_headers(Auth.ERASURE_UNKNOWN_KEY)["Authorization"].removeprefix(
        "Bearer "
    )
    with pytest.raises(InvalidSignatureError):
        _ = verify_token(
            token,
            public_key(ERASURE_PRIVATE_KEY),
            audience=template.claims.aud,
            issuer=template.claims.iss,
            typ=template.header.typ,
        )


def test_none_auth_has_no_header():
    assert auth_headers(Auth.NONE) == {}


def test_case_without_a_request_body_parses():
    case = Case.model_validate_json(json.dumps(_case(_REQUEST)))
    assert case.request.body is None


def test_case_with_a_null_request_body_fails():
    mapping = _case({**_REQUEST, "body": None})
    with pytest.raises(ValidationError, match="omit body instead of null"):
        _ = Case.model_validate_json(json.dumps(mapping))


def test_resolve_body_of_a_case_without_a_body_returns_none():
    case = Case.model_validate_json(json.dumps(_case(_REQUEST)))
    assert resolve_body(case, FIXTURES / "motions-open", NEW_MOTION_ID) is None


def test_with_motion_id_replaces_the_id_in_a_cancel_path():
    path = f"/motions/{FIXTURE_MOTION_ID}/cancel"
    assert with_motion_id(path, NEW_MOTION_ID) == f"/motions/{NEW_MOTION_ID}/cancel"


def test_with_motion_id_keeps_an_erasure_path():
    path = load_case(FIXTURES / "account-erasures/204-erased.json").request.path
    assert with_motion_id(path, NEW_MOTION_ID) == path


def test_open_body_holds_the_new_id():
    raw = cast(
        dict[str, JsonValue],
        json.loads((FIXTURES / "motions-open/request.json").read_bytes()),
    )
    assert open_body(NEW_MOTION_ID) == {**raw, "id": str(NEW_MOTION_ID)}
