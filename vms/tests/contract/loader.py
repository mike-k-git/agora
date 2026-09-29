import uuid
from pathlib import Path
from typing import assert_never

from cryptography.hazmat.primitives import serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import JsonValue, TypeAdapter

from tests.auth_helpers import SERVICE_PRIVATE_KEY, bearer, mint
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


def case_files() -> list[Path]:
    return sorted((FIXTURES / "motions-open").glob("[1-5][0-9][0-9]-*.json"))


def load_case(p: Path) -> Case:
    case = Case.model_validate_json(p.read_bytes())
    if case.case != p.stem:
        raise ValueError(f"{p.name} holds case {case.case}")
    return case


def resolve_body(
    case: Case, directory: Path, motion_id: uuid.UUID
) -> dict[str, JsonValue]:
    body = dict(case.request.body)
    ref = body.pop("$ref", None)
    base: dict[str, JsonValue]
    if ref is None:
        base = {}
    elif isinstance(ref, str):
        base = _BODY.validate_json((directory / ref).read_bytes())
    else:
        raise ValueError(f"{case.case}: $ref must be a string")
    return {**base, **body, "id": str(motion_id)}


def load_token(name: str) -> TokenTemplate:
    return TokenTemplate.model_validate_json(
        (FIXTURES / "tokens" / f"{name}.json").read_bytes()
    )


def auth_headers(auth: Auth, template: TokenTemplate) -> dict[str, str]:
    if auth is Auth.NONE:
        return {}
    elif auth is Auth.SERVICE:
        key = SERVICE_PRIVATE_KEY
    elif auth is Auth.SERVICE_UNKNOWN_KEY:
        key = _UNKNOWN_KEY_PEM
    else:
        assert_never(auth)
    return bearer(
        mint(
            key,
            iss=template.claims.iss,
            aud=template.claims.aud,
            typ=template.header.typ,
            sub=template.claims.sub,
            exp_delta=template.claims.exp_delta,
        )
    )
