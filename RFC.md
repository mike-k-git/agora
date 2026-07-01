# Agora – 42 Transcendence project

Living design document. Settled decisions, invariants, contracts, and open questions live here.

---

## Context

### What we're building

A condo/homeowners association management platform with cryptographically verifiable voting.

### Stack

| Layer | Technology |
|---|---|
| Backend | Python 3.14, FastAPI, Pydantic v2 |
| ORM / DB driver | SQLAlchemy 2.0 async, asyncpg |
| Database | PostgreSQL 18 |
| Database migrations | alembic |
| Task queue | SAQ (async background jobs, retries, dead-letter queue) |
| Blockchain | Solidity smart contract on Avalanche Fuji; AsyncWeb3 for anchoring Merkle commitments |
| Frontend | React 19, TypeScript, Vite, Tailwind |
| Authentication | JWT access/refresh tokens, Google OAuth2, TOTP MFA |
| Testing | pytest, pytest-asyncio, httpx |
| Logging | ELK Stack |
| Deployment | Docker Compose – single `docker compose up` |

### 42 project rules

- 14 module points minimum (major = 2 pts, minor = 1 pt).
- Single `docker compose up` must bring the entire stack.
- Chrome latest – no console errors or warnings.
- All team members must be able to explain the project and their contributions during evaluation.
- Commit history must show meaningful contributions from all team members.
- Privacy Policy and Terms of Service pages must exist and contain real content.

---

## I – Invariants

Contracts that must not break. A PR that violates an invariant must be revised before merge, not worked around.

---

## D – Decisions

Settled choices. The reasoning is here so the decision is not re-argued next session.

---

## API

Voting engine end CRUD endpoints.
Request and response bodies are JSON. All endpoints require authentication unless noted. Errors follow `{ "detail": "..." }` FastAPI convention.

---

## S – Schema notes

Non-obvious schema decisions. Full schema is in the Alembic migrations.

---

## Q – Open questions

Unresolved. Each has a trigger condition for when it becomes worth deciding.

---

## R – Risks

Known failure modes. Each names the catch mechanism.

---

## G – Glossary

| Term | Definition |
|---|---|
| **motion** | A formal proposal put to a vote. Equivalent to "poll" in the codebase. |
| **unit** | A single property (flat, lot) within an organization. The atomic voting unit. |
| **roster** | The frozen set of eligible voters and their weights for a specific motion. |
| **roster_commitment** | A Merkle root over the roster entries, signed by the server and anchored on-chain before voting opens. Proves eligibility was fixed before any ballot was cast. |
| **ballot_event** | An append-only record of a single vote action (cast, change, withdrawal) by a unit on a motion. |
| **leaf** | A single node at the bottom of the Merkle tree, derived from one ballot_event. |
| **salt** | 32 random bytes generated server-side at ballot submission. Included in the leaf formula to prevent brute-forcing the vote choice from the public leaf. |
| **receipt** | The data package given to a voter after sealing: their ballot preimage, Merkle inclusion path, and the server's signed root. Allows client-side verification. |
| **seal** | The process of building the Merkle tree, signing the root, and anchoring it on-chain at poll close. |
| **signed_root** | The Merkle root plus the server's ECDSA signature over it. Proves the root was produced by the server and has not been altered. |
| **anchored_tx** | The blockchain transaction hash of an on-chain anchor call. Present on both `roster_commitment` and `decision`. |
| **tally** | The sum of weights per choice (`yes`, `no`, `abstain`) computed at seal time from the final ballot events. |
| **valid_from / valid_to** | Temporal bounds on a relationship row. `valid_to IS NULL` means currently active. |
| **CRUD layer** | The set of tables owned by the backend team: accounts, parties, units, ownership, occupancy, standing, etc. |
| **governance layer** | The set of tables owned by the voting engine: motions, roster entries, ballots, decisions. |
