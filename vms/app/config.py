from datetime import timedelta
from pathlib import Path
from typing import ClassVar

from eth_typing import ChecksumAddress
from pydantic import (
    AliasChoices,
    BaseModel,
    Field,
    FilePath,
    PostgresDsn,
    field_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict
from web3 import Web3

JWT_ALGORITHMS = ["ES256"]
JWT_LEEWAY = timedelta(seconds=30)
USER_TOKEN_MAX_LIFETIME = timedelta(seconds=300)
# Bounded below Nginx's 60s default upstream read timeout, so a slow anchor answers
# this service's JSON 503 rather than a proxy 504. 30s is 15-20 Fuji blocks against a
# measured 3.8s round trip (24-08-2026)
RECEIPT_TIMEOUT_SECONDS = 30
# In addition to RECEIPT_TIMEOUT_SECONDS under Nginx's 60s total read timeout
ANCHOR_READ_TIMEOUT_SECONDS = 3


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
    model_config: ClassVar[SettingsConfigDict] = SettingsConfigDict(
        extra="ignore", env_nested_delimiter="__"
    )

    database_dsn: PostgresDsn = Field(
        default=...,
        validation_alias=AliasChoices("database_url", "database_dsn"),
    )

    anchor_wallet_private_key: str = Field(default=...)
    anchor_contract_address: ChecksumAddress = Field(default=...)
    rpc_url: str = Field(default=...)
    chain_id: int = Field(default=..., gt=0)
    anchor_deploy_block: int = Field(default=0, ge=0)

    issuer: str = Field(default=...)
    user_token: TokenPolicy = Field(default=...)
    service_token: TokenPolicy = Field(default=...)
    erasure_token: TokenPolicy = Field(default=...)

    openapi_enabled: bool = Field(default=False)

    @field_validator("anchor_contract_address")
    @classmethod
    def _checksum_address(cls, address: str) -> ChecksumAddress:
        return Web3.to_checksum_address(address)


settings = Settings()
