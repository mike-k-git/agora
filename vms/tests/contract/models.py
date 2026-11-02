import enum
import json
import sys
from datetime import timedelta
from pathlib import Path
from typing import ClassVar, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema


class _Strict(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid", frozen=True, strict=True
    )


class Auth(enum.StrEnum):
    SERVICE = "service"
    NONE = "none"
    SERVICE_UNKNOWN_KEY = "service-unknown-key"
    ERASURE = "erasure"
    ERASURE_UNKNOWN_KEY = "erasure-unknown-key"
    USER = "user"
    USER_UNKNOWN_KEY = "user-unknown-key"
    USER_NOT_ON_ROSTER = "user-not-on-roster"


class CoreClass(enum.StrEnum):
    SUCCESS = "success"
    RETRY = "retry"
    RETRY_OR_CANCEL = "retry-or-cancel"
    CONFLICT = "conflict"
    CANCELLED = "cancelled"
    OPERATOR = "operator"
    REJECTED = "rejected"
    RECONCILE = "reconcile"
    FRESH_TOKEN = "fresh-token"


class Request(_Strict):
    method: Literal["POST", "PUT", "DELETE", "GET"]
    path: str = Field(pattern=r"^/")
    auth: Auth
    body: dict[str, JsonValue] | SkipJsonSchema[None] = None

    @model_validator(mode="after")
    def body_not_null(self) -> Self:
        if "body" in self.model_fields_set and self.body is None:
            raise ValueError("omit body instead of null")
        return self


class Response(_Strict):
    status: int = Field(ge=200, le=599)
    body: JsonValue


class Case(_Strict):
    schema_: Literal["../case.schema.json"] = Field(alias="$schema")
    case: str = Field(pattern=r"^[0-9]{3}(?:-[a-z]+)+$")
    state: str = Field(pattern=r"^[a-z]+(?:_[a-z]+)*$")
    request: Request
    response: Response
    core: CoreClass

    @model_validator(mode="after")
    def check_status_code(self) -> Self:
        if self.case[:3] != str(self.response.status):
            raise ValueError(
                f"Case {self.case} does not match status {self.response.status}."
            )
        return self


class TokenHeader(_Strict):
    alg: Literal["ES256"]
    typ: str


class TokenClaims(_Strict):
    iss: str
    aud: str
    sub: str
    exp: str = Field(pattern=r"^\+[0-9]+s$")
    iat: Literal["+0s"] | SkipJsonSchema[None] = None

    @property
    def exp_delta(self) -> timedelta:
        return timedelta(seconds=int(self.exp.removeprefix("+").removesuffix("s")))


class TokenTemplate(_Strict):
    schema_: Literal["../token.schema.json"] = Field(alias="$schema")
    header: TokenHeader
    claims: TokenClaims


if __name__ == "__main__":
    out = Path(sys.argv[1])
    for name, model in ("case", Case), ("token", TokenTemplate):
        _ = (out / f"{name}.schema.json").write_text(
            json.dumps(model.model_json_schema(), indent=2) + "\n"
        )
