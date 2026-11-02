from datetime import timedelta
from pathlib import Path
from typing import ClassVar, Self

from eth_typing import ChecksumAddress
from pydantic import (
    AliasChoices,
    BaseModel,
    Field,
    FilePath,
    PostgresDsn,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict
from web3 import Web3

JWT_ALGORITHMS = ["ES256"]
JWT_LEEWAY = timedelta(seconds=30)
USER_TOKEN_MAX_LIFETIME = timedelta(seconds=300)
# This value bounds the wait for one anchor receipt. 30s is 15 to 20 Fuji
# blocks, against a measured round trip of 3.8s (24-08-2026). The Core worker
# calls this service directly, not through Nginx. The request timeout of Core
# therefore bounds a slow anchor, and Core sets it above the measured worst
# case of OPEN and SEAL.
RECEIPT_TIMEOUT_SECONDS = 30

# This value bounds the wait until the finalized block holds the anchor. Only
# Anvil does not wait (chain.CHAINS_WITHOUT_FINALITY). The public Fuji RPC
# served latest 2 to 6 blocks ahead of finalized (28-10-2026), about 12s. Past
# the limit, OPEN and SEAL return 503, and the motion stays in anchoring or
# sealing.
FINALITY_TIMEOUT_SECONDS = 15

# This value is the pause between two reads of the slot at finalized.
FINALITY_POLL_SECONDS = 1

# This value bounds each RPC call. connect gives it to the provider, and each
# call gets one try. A node that answers each call slowly can keep a request
# open longer than the request timeout of Core.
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

    @model_validator(mode="after")
    def _distinct_typs(self) -> Self:
        if self.erasure_token.typ == self.service_token.typ:
            raise ValueError(
                "ERASURE_TOKEN__TYP and SERVICE_TOKEN__TYP must be different"
            )
        return self


settings = Settings()
