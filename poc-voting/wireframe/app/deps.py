import uuid
from collections.abc import AsyncIterable
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from web3 import AsyncWeb3
from web3.contract import AsyncContract

from app.db import AsyncSessionLocal
from app.models import Motion


async def get_session() -> AsyncIterable[AsyncSession]:
    async with AsyncSessionLocal() as session:
        yield session


SessionDep = Annotated[AsyncSession, Depends(get_session)]


def get_w3(request: Request) -> AsyncWeb3:
    return request.app.state.w3


W3Dep = Annotated[AsyncWeb3, Depends(get_w3)]


def get_contract(request: Request) -> AsyncContract:
    return request.app.state.contract


ContractDep = Annotated[AsyncContract, Depends(get_contract)]


async def get_motion(motion_id: uuid.UUID, session: SessionDep) -> Motion:
    motion = await session.scalar(select(Motion).where(Motion.id == motion_id))

    if motion is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="unknown motion")

    return motion


MotionDep = Annotated[Motion, Depends(get_motion)]
