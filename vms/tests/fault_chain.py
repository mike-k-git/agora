import uuid
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import override

from eth_typing import BlockNumber
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import chain
from app.base import Base
from app.lifecycle import TERMINAL
from app.models import Motion

Hook = Callable[[uuid.UUID], Awaitable[None]]
Step = Callable[[chain.Web3Chain, uuid.UUID, chain.Kind, bytes], Awaitable[str]]


@dataclass
class Faults:
    _sessions: async_sessionmaker[AsyncSession]
    commits: list[bytes] = field(default_factory=list)
    _steps: deque[Step] = field(default_factory=deque)
    _reads: deque[tuple[chain.Kind | None, Hook]] = field(default_factory=deque)
    _not_final: int = 0

    def broadcast_fails(
        self, *, before: Hook | None = None, error: Exception | None = None
    ) -> None:
        async def step(
            _inner: chain.Web3Chain,
            motion_id: uuid.UUID,
            _kind: chain.Kind,
            _value: bytes,
        ) -> str:
            if before is not None:
                await before(motion_id)
            if error is not None:
                raise error
            raise RuntimeError("broadcast fails")

        self._steps.append(step)

    def reverts(self) -> None:
        async def step(
            _inner: chain.Web3Chain,
            _motion_id: uuid.UUID,
            _kind: chain.Kind,
            _value: bytes,
        ) -> str:
            raise chain.AnchorRevertedError("reverted")

        self._steps.append(step)

    def insufficient_funds(self) -> None:
        async def step(
            _inner: chain.Web3Chain,
            _motion_id: uuid.UUID,
            _kind: chain.Kind,
            _value: bytes,
        ) -> str:
            raise chain.InsufficientFundsError("insufficient funds")

        self._steps.append(step)

    def wrong_chain(self) -> None:
        async def step(
            _inner: chain.Web3Chain,
            _motion_id: uuid.UUID,
            _kind: chain.Kind,
            _value: bytes,
        ) -> str:
            raise chain.WrongChainError("wrong chain")

        self._steps.append(step)

    def lost_receipt(self) -> None:
        async def step(
            inner: chain.Web3Chain, motion_id: uuid.UUID, kind: chain.Kind, value: bytes
        ) -> str:
            _ = await inner.commit(motion_id, kind, value)
            raise RuntimeError("receipt lost")

        self._steps.append(step)

    def lost_race(self, row: Callable[[str, bytes], Base]) -> None:
        async def step(
            inner: chain.Web3Chain, motion_id: uuid.UUID, kind: chain.Kind, value: bytes
        ) -> str:
            tx = await inner.commit(motion_id, kind, value)
            async with self._sessions() as rival:
                rival.add(row(tx, value))
                _ = await rival.execute(
                    update(Motion)
                    .where(Motion.id == motion_id)
                    .values(motion_status=TERMINAL[kind])
                )
                await rival.commit()
            return tx

        self._steps.append(step)

    def before(self, hook: Hook) -> None:
        async def step(
            inner: chain.Web3Chain, motion_id: uuid.UUID, kind: chain.Kind, value: bytes
        ) -> str:
            await hook(motion_id)
            return await inner.commit(motion_id, kind, value)

        self._steps.append(step)

    def after(self, hook: Hook) -> None:
        async def step(
            inner: chain.Web3Chain, motion_id: uuid.UUID, kind: chain.Kind, value: bytes
        ) -> str:
            tx = await inner.commit(motion_id, kind, value)
            await hook(motion_id)
            return tx

        self._steps.append(step)

    def not_final(self) -> None:
        self._not_final += 1

    def next_step(self) -> Step | None:
        return self._steps.popleft() if self._steps else None

    def deny_final(self) -> bool:
        if self._not_final == 0:
            return False
        self._not_final -= 1
        return True

    def before_read(self, hook: Hook, *, kind: chain.Kind | None = None) -> None:
        self._reads.append((kind, hook))

    def next_read(self, kind: chain.Kind) -> Hook | None:
        for i, (k, h) in enumerate(self._reads):
            if k is None or k == kind:
                del self._reads[i]
                return h
        return None


@dataclass(frozen=True)
class FaultChain(chain.Chain):
    inner: chain.Web3Chain
    faults: Faults

    @override
    async def slot(
        self, motion_id: uuid.UUID, kind: chain.Kind
    ) -> tuple[BlockNumber, bytes]:
        hook = self.faults.next_read(kind)
        if hook is not None:
            await hook(motion_id)
        return await self.inner.slot(motion_id, kind)

    @override
    async def anchor_tx(
        self, motion_id: uuid.UUID, kind: chain.Kind, head: BlockNumber
    ) -> str | None:
        return await self.inner.anchor_tx(motion_id, kind, head)

    @override
    async def is_final(
        self, motion_id: uuid.UUID, kind: chain.Kind, value: bytes
    ) -> bool:
        if self.faults.deny_final():
            return False
        return await self.inner.is_final(motion_id, kind, value)

    @override
    async def commit(self, motion_id: uuid.UUID, kind: chain.Kind, value: bytes) -> str:
        self.faults.commits.append(value)
        step = self.faults.next_step()
        if step is None:
            return await self.inner.commit(motion_id, kind, value)
        return await step(self.inner, motion_id, kind, value)
