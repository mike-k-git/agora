from sqlalchemy.ext.asyncio import (
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import settings

ENGINE_ARGS = {"server_settings": {"lock_timeout": "3000"}}

engine = create_async_engine(
    str(settings.database_dsn),
    pool_pre_ping=True,
    connect_args=ENGINE_ARGS,
)

AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass
