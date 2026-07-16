from pydantic import AliasChoices, Field, PostgresDsn, RedisDsn
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_dsn: PostgresDsn = Field(
        default=..., validation_alias=AliasChoices("database_url", "database_dsn")
    )

    anchor_wallet_private_key: str = Field(default="")
    anchor_contract_address: str = Field(default="")
    rpc_url: str = Field(default="")


settings = Settings()
