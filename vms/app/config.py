from datetime import timedelta
from pathlib import Path

from pydantic import (
    AliasChoices,
    BaseModel,
    Field,
    FilePath,
    PostgresDsn,
    field_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

JWT_ALGORITHMS = ["ES256"]
JWT_LEEWAY = timedelta(seconds=30)
USER_TOKEN_MAX_LIFETIME = timedelta(seconds=300)


class TokenPolicy(BaseModel):
    public_key_file: FilePath = Field(default=...)
    audience_key: str = Field(default=..., min_length=1)
    typ: str = Field(default=..., min_length=1)

    @field_validator("public_key_file")
    @classmethod
    def _nonempty(cls, p: Path) -> Path:
        if not p.read_text().strip():
            raise ValueError(f"empty key file: {p}")
        return p


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", env_nested_delimiter="__")

    database_dsn: PostgresDsn = Field(
        default=...,
        validation_alias=AliasChoices("database_url", "database_dsn"),
    )

    anchor_wallet_private_key: str = Field(default=...)
    anchor_contract_address: str = Field(default=...)
    rpc_url: str = Field(default=...)

    issuer: str = Field(default=...)
    user_token: TokenPolicy = Field(default=...)
    service_token: TokenPolicy = Field(default=...)
    erasure_token: TokenPolicy = Field(default=...)


settings = Settings()
