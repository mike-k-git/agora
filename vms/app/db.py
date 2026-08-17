from sqlalchemy.ext.asyncio import (
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import settings

ENGINE_ARGS = {
    "pool_pre_ping": True,
    "hide_parameters": True,
    "connect_args": {"server_settings": {"lock_timeout": "3000"}},
}

engine = create_async_engine(str(settings.database_dsn), **ENGINE_ARGS)

AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass
