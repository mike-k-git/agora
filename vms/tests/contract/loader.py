import uuid
from pathlib import Path
from typing import assert_never

from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import JsonValue, TypeAdapter

from tests.auth_helpers import (
    ERASURE_PRIVATE_KEY,
    SERVICE_PRIVATE_KEY,
    USER_PRIVATE_KEY,
    bearer,
    mint,
)
from tests.contract.models import Auth, Case, TokenTemplate
from tests.contract.paths import FIXTURES

_BODY = TypeAdapter(dict[str, JsonValue])

_UNKNOWN_KEY_PEM = (
    ec.generate_private_key(ec.SECP256R1())
    .private_bytes(
        encoding=ser.Encoding.PEM,
        format=ser.PrivateFormat.PKCS8,
        encryption_algorithm=ser.NoEncryption(),
    )
    .decode()
)

NOT_ON_ROSTER_SUB = "4f649d2a-6a6c-400c-b9f9-bc8153c59634"


def case_files() -> list[Path]:
    return sorted(FIXTURES.glob("*/[1-5][0-9][0-9]-*.json"))


def case_id(path: Path) -> str:
    return f"{path.parent.name}/{path.stem}"


def load_case(p: Path) -> Case:
    case = Case.model_validate_json(p.read_bytes())
    if case.case != p.stem:
        raise ValueError(f"{p.name} holds case {case.case}")
    return case


_OPEN_REQUEST = FIXTURES / "motions-open/request.json"
_ERASURE_REQUEST = FIXTURES / "account-erasures/request.json"


def _open_request() -> dict[str, JsonValue]:
    return _BODY.validate_json(_OPEN_REQUEST.read_bytes())


def _read_motion_id() -> str:
    raw = _open_request()["id"]
    if not isinstance(raw, str):
        raise ValueError(f"id is not of type string in {_OPEN_REQUEST}")
    return raw


def resolve_body(
    case: Case, directory: Path, motion_id: uuid.UUID
) -> dict[str, JsonValue] | None:
    if case.request.body is None:
        return None
    body = dict(case.request.body)
    ref = body.pop("$ref", None)
    base: dict[str, JsonValue]
    if ref is None:
        base = {}
    elif isinstance(ref, str):
        base = _BODY.validate_json((directory / ref).read_bytes())
    else:
        raise ValueError(f"{case.case}: $ref must be a string")
    merged = {**base, **body}
    if "id" not in merged:
        return merged
    return {**merged, "id": str(motion_id)}


def load_token(name: str) -> TokenTemplate:
    return TokenTemplate.model_validate_json(
        (FIXTURES / "tokens" / f"{name}.json").read_bytes()
    )


def sign(
    template: TokenTemplate,
    private_pem: str,
    *,
    iat: bool = False,
    sub: str | None = None,
) -> str:
    return mint(
        private_pem,
        iss=template.claims.iss,
        aud=template.claims.aud,
        typ=template.header.typ,
        sub=template.claims.sub if sub is None else sub,
        exp_delta=template.claims.exp_delta,
        iat=iat or (template.claims.iat is not None),
    )


def auth_headers(auth: Auth) -> dict[str, str]:
    match auth:
        case Auth.NONE:
            return {}
        case Auth.SERVICE:
            return bearer(sign(load_token("service"), SERVICE_PRIVATE_KEY))
        case Auth.SERVICE_UNKNOWN_KEY:
            return bearer(sign(load_token("service"), _UNKNOWN_KEY_PEM))
        case Auth.ERASURE:
            return bearer(sign(load_token("erasure"), ERASURE_PRIVATE_KEY))
        case Auth.ERASURE_UNKNOWN_KEY:
            return bearer(sign(load_token("erasure"), _UNKNOWN_KEY_PEM))
        case Auth.USER:
            return bearer(sign(load_token("user"), USER_PRIVATE_KEY))
        case Auth.USER_UNKNOWN_KEY:
            return bearer(sign(load_token("user"), _UNKNOWN_KEY_PEM))
        case Auth.USER_NOT_ON_ROSTER:
            return bearer(
                sign(load_token("user"), USER_PRIVATE_KEY, sub=NOT_ON_ROSTER_SUB)
            )
        case _:
            assert_never(auth)


MOTION_ID = _read_motion_id()


def with_motion_id(text: str, motion_id: uuid.UUID) -> str:
    return text.replace(MOTION_ID, str(motion_id))


def open_body(motion_id: uuid.UUID) -> dict[str, JsonValue]:
    body = _open_request()
    return {**body, "id": str(motion_id)}


def erasure_body(subject_id: uuid.UUID) -> dict[str, JsonValue]:
    body = _BODY.validate_json(_ERASURE_REQUEST.read_bytes())
    return {**body, "subjectId": str(subject_id)}


def expected_body(body: JsonValue, motion_id: uuid.UUID) -> JsonValue:
    if not isinstance(body, dict):
        return body
    out: JsonValue = {}
    for key, value in body.items():
        if key == "motion_id" and value == MOTION_ID:
            out[key] = str(motion_id)
        elif isinstance(value, list):
            out[key] = [
                {**row, "motion_id": str(motion_id)}
                if isinstance(row, dict) and row.get("motion_id") == MOTION_ID
                else row
                for row in value
            ]
        else:
            out[key] = value
    return out
