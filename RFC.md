# RFC — Agora [42 Transcendence Project]

Living design document. Settled decisions, invariants, schema contracts,
risks, and growth opportunities live here. Open questions are in **Q**.

---

## Context

### What we're building

A condo/homeowners association management platform with cryptographically verifiable voting.

### Stack

| Layer | Technology |
|---|---|
| Core backend | Node.js 24, TypeScript, Fastify 5 |
| Voting engine | Python 3.14, FastAPI, Pydantic v2 |
| ORM / DB driver | Prisma 7 (Core); SQLAlchemy 2.0 async and asyncpg (VMS) |
| Database | PostgreSQL 18 (Core); PostgreSQL 18 (VMS) |
| Database migrations | Prisma (Core); Alembic (VMS) |
| Background jobs | No separate queue: Core's in-process workers claim leased outbox rows in PostgreSQL and retry them |
| Blockchain | Solidity smart contract on Avalanche Fuji; AsyncWeb3 for anchoring Merkle commitments |
| Frontend | Next.js 16 (App Router, standalone server) with a BFF in its Route Handlers and Server Actions; React 19, TypeScript, Tailwind 4; installed with npm, outside the pnpm workspace |
| Authentication | Email/password; HS256 Core access JWTs; opaque rotating refresh tokens; a separate HS256 browser session cookie signed by the frontend with `JWT_SECRET`; no second factor: 2FA was dropped (#199, closed as not planned on 29/11); Google OAuth2 deferred (team meeting 17/10) |
| Testing | Node test runner (Core); pytest, pytest-asyncio, httpx (VMS) |
| Logging | ELK Stack |
| Deployment | Docker Compose – `make evaluate` on a new clone. Its separate steps are `make init-certs`, `make vault-init-prod` and `make prod` |

### 42 project rules

- 14 module points minimum (major = 2 pts, minor = 1 pt).
- Single `docker compose up` must bring the entire stack.
- Chrome latest – no console errors or warnings.
- All team members must be able to explain the project and their contributions during evaluation.
- Commit history must show meaningful contributions from all team members.
- Privacy Policy and Terms of Service pages must exist and contain real content.

## I — Invariants

Contracts that must not break. A PR that violates an invariant must be
revised before merge, not worked around.

---

**I1 — Append-only audit trail**
No row in the governance layer (motions, decisions, clauses, proposals)
is ever deleted or updated in place. Corrections and supersessions are
new rows referencing what they replace. This invariant exists so that
the state of the system at any past point in time is always
reconstructable from the DB alone, without relying on logs or backups.
Future features (formal notices, financial records) must follow the same
pattern.

Two exceptions apply to motions. A motion in `DRAFT` may change in place and
may be deleted; the database rejects the deletion of a motion in any other
status. Data that exists only for a draft is deleted with it, in the same
transaction: today, its attachment, when no other motion uses it. A feature
that attaches new data to a draft must delete it with the draft. Records of a
motion's history (roster snapshot, commands, journal rows, clauses it created)
are created only after `DRAFT` and keep restrictive foreign keys.

The fields `status`, `updated_at`, `cancel_reason`, `cancelled_at` and
`cancelled_by_user_id` of a motion change in place; the append-only
`motion_status_transitions` journal holds one row for each status change.
The three cancel fields of a new request are written together in one update,
once, when cancellation is requested, and never change afterwards. Existing
partial legacy metadata is preserved without filling unknown fields.
`cancelled_at` is the request time, distinct
from the journal time of the eventual cancellation status change. A
worker-driven status change has an empty journal actor. If VMS reports a
cancellation without a Core admin request, unknown cancel fields remain
NULL permanently; neither the worker nor migration invents their values.
Any other field that changes in place needs a change to this invariant.

These motion exceptions were agreed on
[#170](https://github.com/mike-k-git/agora/issues/170#issuecomment-6172070911)
and [confirmed by the VMS owner](https://github.com/mike-k-git/agora/issues/170#issuecomment-6172469890).
The atomic cancellation request rule was clarified in
[#177](https://github.com/mike-k-git/agora/pull/177#issuecomment-6190640172).
Legacy motions retain unknown earlier history; the journal migration does
not synthesize status changes or publication evidence.

---

**I2 — Unit is the atomic voting identity**
Votes belong to units, not to person accounts. No vote row may carry a
foreign key to an account. Eligibility and weight are properties of the
unit's current roster entry, not of the person who clicks the button.
This ensures that when a tenant moves out or an owner sells, historical
vote records require no modification and contain no personal data
requiring GDPR erasure.

---

**I3 — Motion immutability after publication**
Once a motion moves from `DRAFT` to `PUBLISHED`, its content (title,
description, clause references, proposed wording, quorum threshold,
scheduled open/close times) is frozen. No field may be updated. If a
correction is needed, the motion must be cancelled and recreated. This
invariant protects voters who read the motion during the reading window
from seeing a different version than those who read it later.

---

**I4 — Roster and decision rule frozen before voting opens**
The eligible unit set and unit weights for a motion are computed and committed
(as a Merkle root anchored on-chain) at the moment the motion transitions to
`OPEN`, before any ballot is accepted. The motion's decision rule – threshold,
quorum basis, quorum threshold – is committed in the same tree. A rule edit
after `OPEN` is caught at seal: the recomputed roster root stops matching the
anchor, and the seal fails. No eligibility change after that point affects the
current motion's tally. A Core-user link may authorize someone to act for
a frozen unit, but it is not part of the roster commitment and may be cleared
without changing eligibility, weight, or proofs.

---

**I5 — Clause supersession, never deletion**
A clause row is never deleted. A passing motion that amends a clause
creates a new clause row with `parent_clause_id` pointing to the
previous version and marks the previous row `superseded`. A passing
motion that repeals a clause marks it `repealed`. Revival of a repealed
clause creates a new row whose `parent_clause_id` references the repealed
clause.

---

**I6 — No direct user-to-user messaging**
The system has no private messaging, chat, or direct communication
channel between accounts. All communication flows through the
notification system (system-generated) or through the public proposal
board. This is a deliberate MVP scope decision, not a technical
limitation.

---

**I7 — Results hidden until seal**
Vote tallies are never exposed via any API endpoint while a motion is in
`OPEN` state. The tally is computed once, at seal time, and stored on
the decision row. No partial counts, no live percentages.

---

## D — Decisions

Settled choices. The reasoning is recorded so decisions are not
re-argued in future sessions.

---

**D1 — Motion lifecycle**

**Evaluation scope (#415).** Admin cancellation is unavailable in the evaluation.
The live admin UI hides Cancel motion. The cancellation rules below describe
the agreed design.

**Decided 19/10.** Closing, seal and result finalization run as scheduled Core
workers (`core/backend/src/modules/motions/voting-application.ts`). Operator
cancellation of a never-opened motion is the `recovery cancel-motion` command
(`core/backend/src/modules/delivery/recovery-cli.ts`); operator recovery of a
failed SEAL or result is not built yet (#189/#192/#223).

```
DRAFT → PUBLISHED → OPEN → SEAL_IN_PROGRESS
                              ├→ CLOSED_YES
                              ├→ CLOSED_NO
                              ├→ CANCELLED_NO_QUORUM
                              └→ SEAL_FAILED

PUBLISHED | OPEN → CANCELLED_BY_ADMIN
```

The ordinary draft publishes atomically, without a separate `IN_PROGRESS` step
(#159/#168). That legacy state remains internal/admin-only. OPEN and the normal
closing path require verified VMS opening; a due timestamp alone does not suffice.

| State | Description |
|---|---|
| `DRAFT` | Editable, admin-visible only |
| `IN_PROGRESS` | Legacy internal preparation; not the ordinary draft/publication path. |
| `PUBLISHED` | Immutable (I3), visible for reading. No voting yet. Publication stores one notice per eligible membership atomically with status/history; list/read/push follow under #194/#201. |
| `OPEN` | VMS opening confirmed. Ballots also require a live deadline, active account, frozen-unit authority and no cancellation/closing intent. |
| `SEAL_IN_PROGRESS` | Voting unavailable. SEAL anchoring or result reconciliation is pending, including validation after an anchor receipt. |
| `CLOSED_YES` | Retained SEAL receipt and matching validated tally establish a passed result. |
| `CLOSED_NO` | Retained SEAL receipt and matching validated tally establish a failed result. |
| `CANCELLED_NO_QUORUM` | Retained SEAL receipt and matching validated tally establish no quorum. Not a result for voting that never opened. |
| `CANCELLED_BY_ADMIN` | Cancelled with no result. Residents receive a cancellation notice with the reason (D14/#194; delivery not built here). Ordinary admin authority is limited as below; the legacy enum also represents audited operator cancellation. An already-anchored roster is not erased. |
| `SEAL_FAILED` | Operator-blocked closing or finalisation. Not proof that the anchor failed, and never renewed voting or admin re-seal authority. |

**Window and admission.** The scheduled interval from `opensAt` to `closesAt`
is at least 30 minutes. Admins may choose longer; opening delays never extend it.
Publication precedes opening, with no fixed minimum reading delay. Core checks
the deadline itself, independently of scheduler/status. VMS stores no motion
deadline: Core issues tokens whose expiry plus VMS's allowance does not exceed
close, and VMS checks expiry after its
motion lock. The signer can stop admission in the fractional-second tail before
close. This is not a guarantee that a remote commit occurs before `closesAt`.

**Opening delays.** The confirmation clock is decided on #210 (22/10): Core
samples its database clock after the required locks and completion checks.
Strictly before `closesAt` is timely; equality or later is late. A timely sample
still takes normal closing if the transaction commits after close (E3). This is
not a promise about physical commit time or usable voting time. Core stores that
first accepted confirmation once: `motion_commands.first_confirmed_at` and
`first_confirmation_timely` keep their first value, and a database trigger
refuses any later change (migration `20261022160000_open_confirmation_and_operator_cancel`).

A timely first OPEN confirmation uses only the remaining window. With less than
30 minutes left, warn the admin, who may cancel before close and before Core has
recorded a closing request (SEAL intent), then create a new motion. Do not
reschedule automatically.
First confirmation **at or after** `closesAt` is an operational error: retain the
verified receipt but send **no SEAL and publish no result**. Expiry before roster
preparation follows the same direction, without a fabricated late roster.
An exact replay of genuine pre-close confirmation does not reclassify the motion
as never opened. Response, dispatch and replay times cannot replace the accepted
database-clock evidence, and missing historical evidence must not be guessed.

**Cancellation and display.** An admin may cancel only PUBLISHED/OPEN, strictly
before close and before any SEAL intent. Preserve the immutable request metadata.
For never-opened operational errors, the infra operator cancels through a new
audited CLI command: request ID, reason code, a check that the inspected state
has not changed (expected-state fence), and audit.
Cancel locally only if no OPEN attempt ever reached `dispatching`, including a
prepared but never-sent motion. The local abort must durably block every later
send, including an already-claimed worker. Once dispatch may have occurred,
resolve the original OPEN history before normal fenced CANCEL delivery; a lost
answer is not proof that VMS received nothing. An already-cancelled response
reconciles cancellation without another CANCEL. Unresolved older attempts or
contradictory evidence stop unsafe progress. Use `CANCELLED_BY_ADMIN`, with no fake admin user or
rewritten admin request. Core proposes a NULL journal actor with separate trusted
execution audit; its schema/fences remain to review. Operator cancellation is
built as `recovery cancel-motion` (`core/backend/src/modules/delivery/recovery-cli.ts`).

Before operator cancellation, the frontend cannot distinguish never-opened from
genuine finalisation and may show "Finalising results". This gap was accepted for
evaluation on 20/10; cancel promptly under #190/#186 without bypassing safety
fences. The display never authorises SEAL or a result. Completed cancellation
uses the ordinary cancelled display, no result, no special label or new DTO field.

**Normal closing.** For genuinely pre-close confirmed OPEN with no CANCEL intent,
the close transaction journals `OPEN -> SEAL_IN_PROGRESS` and enqueues one SEAL.
At close, Core refuses ballots even if that transaction is delayed. Retain the
validated SEAL anchor receipt, then require a matching validated tally before
atomically persisting immutable result evidence and its terminal transition.
SEAL 200 alone is not an outcome. See D17 for recovery; the same operation and
evidence survive retries, crashes and operator intervention.

Retain all roster proofs and older-OPEN attempt safeguards. Lease expiry, a
BLOCKED command, a later insufficient-funds reply or a generic state read does
not prove every older sender stopped. No replacement roster or forced CANCEL
is authorised by these policy changes. Implementation detail and acceptance:
[`late-open-closing-policy.md`](core/backend/docs/late-open-closing-policy.md).

---

**D2 — Motion eligibility types**

Every motion is explicitly typed as `TENANT_VOTING` or `OWNER_VOTING`.
Mixed eligibility does not exist.

- `TENANT_VOTING`: if the unit has an active occupancy record, the
  tenant account votes. If no active occupancy exists, the owner account
  votes as fallback.
- `OWNER_VOTING`: only the owner account votes, always. Every active
  unit has an owner by definition.

---

**D3 — Vote weight**

One unit, one vote. An account that owns multiple units holds one vote
per unit. Weight is recorded on the roster entry at freeze time (I4),
not recomputed at tally time.

Any co-owner casts the unit's single ballot at the unit's full weight,
latest wins.

---

**D4 — Quorum definition**

Quorum is defined per motion as a required participation percentage of
all eligible units in the frozen roster. A unit that casts no ballot by
close time is counted as non-participating. If the ratio of
participating units to total eligible units is below the threshold, the
motion resolves as `CANCELLED_NO_QUORUM` regardless of the YES/NO
split. Quorum threshold is set by the admin at motion creation and is
immutable after publication (I3).

Core's MVP contract uses headcount quorum: each frozen unit contributes one to
the denominator. VMS also implements a weight-basis engine mode; if a later Core
contract selects it, the numerator is participating ballot weight and the
denominator is total frozen roster weight. Identity erasure changes neither
denominator: the retained frozen unit contributes one under headcount or its
frozen weight under weight basis.

---

**D5 — Ballot choices**

Two valid cast choices: `YES`, `NO`. Plus `WITHDRAWN`

- A unit that casts no ballot at all does not count toward quorum.
- A withdrawn unit may re-cast while the motion is open.
  A withdrawn vote does not count toward quorum or tally.

---

**D6 — Merkle commitment strategy**

At open time, one Merkle tree is built with exactly one leaf per unique frozen
unit. Multiple account-authorization rows for a co-owned unit are first
collapsed after verifying that they all carry the same weight. Each leaf is:

```leaf = hash(prefix + motion_id + unit_id + weight)```

The tree carries one further leaf, over the motion's decision rule:

```leaf = hash(prefix + motion_id + threshold + quorum_basis + quorum_threshold)```

This commitment represents a frozen snapshot of all eligible units and the rule
that will be applied to them.

At seal time, another Merkle tree is built. Each leaf is derived from one
final ballot event:

```leaf = sha256(0x00 + motion_id + sha256(unit_id + salt) + choice + weight)```

The unit and salt enter as one commitment, `sha256(unit_id + salt)`, and
`weight` is the decimal string with four places (`vms/app/merkle.py`,
`commitment` and `ballot_leaf`).

`salt` is 32 random bytes generated server-side at ballot submission
time and stored alongside the vote. Its purpose is to prevent
brute-forcing the vote choice from the public leaf hash (since the
choice space is only three values).

The tally result (`yes_weight`, `no_weight`, `quorum_met`,
`final_status`) is aggregate-only.

At seal the server signs and anchors a decision digest, not the sealed root:

```digest = sha256(abi_encode(motion_id, kind, preimage_version, roster_root, sealed_root, threshold, quorum_basis, quorum_threshold, tally_yes, tally_no, quorum_met, outcome))```

A root proves which ballots were counted. It does not attest to what they were
counted as, so under a bare root the published tally and outcome sit outside
the commitment. The digest closes that: every value the API serves as the
decision is inside the hash the chain holds.

The signature is secp256k1 over an EIP-191 envelope, and the digest goes into
the smart contract's sealed slot on Avalanche Fuji. `preimage_version` names
the layout the digest was built under, so a later layout can be added without
invalidating what is already anchored.

A receipt is stored per ballot event for voter-side verification. It carries
the leaf preimage, the inclusion path, every value the digest covers, and the
signed digest.

**Documented limitation:** the server constructs the tree from data it
controls. The commitment proves post-seal tamper-evidence, not pre-seal
operator honesty. Commit-reveal with voter-held keys would close this
gap but requires external wallet infrastructure (e.g. MetaMask)
disproportionate to this use case. This limitation is acknowledged in
the README.

---

**D7 — Clause structure**

**Status (17/10): postponed.** Bylaws, clauses and proposals are outside the evaluation scope; this decision stays as the design if they come back.

Bylaws are stored as individual numbered clauses, not as a monolithic
document. Sub-clauses (4.a, 4.b) are part of the parent clause's text
field, not separate rows. A motion that amends clause 4 replaces the
entire clause 4 row (including all sub-clauses) with a new version. This
matches how legal amendments are typically drafted (whole-clause
replacement) and keeps the schema simple.

---

**D8 — Initial bylaw ingestion**

**Status (17/10): postponed.** Bylaws, clauses and proposals are outside the evaluation scope; this decision stays as the design if they come back.

Two paths, both ending in structured clause rows:

- **PDF upload:** stored as a file attachment; the admin extracts clause
  text into individual rows during an admin-verified parsing step.
- **Manual entry:** admin adds clauses one by one.

Both paths produce identical storage. The PDF is retained as a reference
artifact. Automated PDF parsing (OCR + AI extraction) is a growth
opportunity (see Growth Opportunities).

---

**D9 — Proposal board**

**Status (17/10): postponed.** Bylaws, clauses and proposals are outside the evaluation scope; this decision stays as the design if they come back.

Any resident (owner or tenant) can submit a proposal — a free-text
suggestion for something they want the building to address. Proposals
have no formal voting mechanism.

- Residents can react with thumbs-up or thumbs-down (one reaction per
  unit, changeable).
- Admins see proposals ranked by net reaction score.
- Admins archive proposals with a mandatory reason field.
- Archiving sends a notification to all residents with the reason
  visible.
- Archived proposals remain visible in proposal history (I1).
- There is no technical link between a proposal and a motion. A proposal
  can inspire a motion but the admin creates the motion independently.

---

**D10 — Organization onboarding**

A separate platform operator approves new organizations and assigns the first
admin account. Any user may submit an organization request; a superuser
reviews it. Approval creates the organization and makes the requester its
first administrator in one transaction. Rejection requires a reason, and a
reviewed request stays visible in the request history. The building admin
then creates units and assigns owner and tenant accounts.

- A user may hold at most one pending request. After a review, they may
  submit again.
- The reviewer is identified by configuration, not by a Core account role.
  Reviewing a request upserts the reviewer into the `super_user` table as a
  platform operator.
- Organization requests and their reviews are the in-band replacement for the
  earlier manual out-of-band approval flow.

- Units without an owner account are inactive and excluded from rosters.
- Tenant assignment is optional.
- Admin changes to the unit list (additions or removals) trigger a
  notification to all current active units. Not built: Core writes only the
  "Motion published" notification.
- Ownership and occupancy changes do not trigger building-wide
  notifications.
- The superuser approves or rejects requests from a terminal, through Core's
  endpoints; there is no review screen (team meeting 17/10). The superuser is
  a Core account whose ID is listed in `SUPERUSER_USER_IDS`: from the terminal
  it signs in and calls the review routes.
- **Invites.** An invite names an email, a unit and a role. An address that
  already has an account is added in a holding status and confirms with a
  button in an email; while held, it has no access to the organization and is
  left out of motion rosters. An address with no account gets an email to
  create one; an account created from that link with exactly the invited email
  confirms the address and accepts the invite. An account with any other email
  cannot claim the invite. (#219; agreed 19/10)
  Today an admin's screen shows a one-time link to `/join`, valid for 7 days,
  and the admin hands it over. Core accepts the claim only from a signed-in
  account whose email matches the invite. Email delivery and confirmation are
  still pending under #219. An address that has already held a unit in the
  building is seated directly, without a holding status or a confirmation.
- **Units.** A unit can be deleted only while no membership, current or
  ended, and no invite refers to it
  (`core/backend/src/modules/organizations/repository.ts`). When an
  admin changes a unit's owner, ownership passes from one owner to the next,
  never back to empty. Account erasure is the exception: it ends the erased
  account's memberships (D11). If the unit is left with no active owner, it is
  inactive for future rosters until an admin assigns one (a later change may
  keep it in the electorate; #224). Erasing a tenant, or one of several owners,
  leaves the unit active, and rosters already frozen do not change. Memberships
  are never deleted; they end with `valid_to`, so tenure history is kept.
- **Organization deletion** is allowed only when no motion went past `DRAFT`
  and the organization has no membership, proposal or clause; otherwise it is
  not deleted. Deletion removes its draft motions, invites, units and
  administrator assignments (`core/backend/src/modules/organizations/repository.ts`).
  (19/10; the code's rule kept on 30/11)

---

**D11 — GDPR / Core account erasure**

Core account erasure is synchronous self-service credential erasure and
account pseudonymization, not hard deletion or complete data-subject erasure.
`POST /auth/account-erasure` requires a valid Core access token and the current
password in the strict JSON body `{ "password": string }`. The target is always
the access-token subject; the request accepts no account identifier and grants
no administrative erasure authority. This slice supports password-backed
accounts. OAuth-only self-service erasure requires provider reauthentication
and must be implemented before OAuth accounts are enabled.

A valid-format wrong password or an account that cannot complete password
step-up returns the same generic
`401 { "detail": "Account erasure could not be authorized." }` without a
bearer challenge. Malformed input uses the normal generic `400`. Successful
erasure returns `204` with no body and `Cache-Control: no-store` after the Core
transaction commits. The `204` confirms that VMS erasure was durably queued,
not that VMS has already converged. After commit, the former Core access token
is rejected as an invalid token, so a retry after a lost successful response
receives the generic access `401`.

Password verification uses a credential snapshot without holding a database
lock during Argon2. The erasure transaction then locks the user row `FOR
UPDATE` and proceeds only if the account is still active and the stored hash
still equals the verified snapshot. A changed hash or a concurrent completed
erasure returns the same generic authorization failure. This prevents an old
password from authorizing erasure after a concurrent password change and makes
two concurrent erasure requests produce at most one `204`.

Every Core transaction that acquires user lifecycle locks sets server-side
transaction-local timeouts before the first lock. Defaults are
`lock_timeout = 3000ms` and `statement_timeout = 4000ms`, both below the
adapter's 5000ms client-side `query_timeout`; deployments may lower but not
remove them. A lock or statement timeout rolls the whole transaction back and
returns a generic retryable `503`, with no partial erasure, roster snapshot, or
outbox event. This applies to erasure and to the roster-snapshot transaction,
which locks multiple users.

`users.anonymized_at IS NULL` is the active-account predicate. Erasure takes
the user row `FOR UPDATE` and, in one transaction, nulls email, first and last
name, password hash, OAuth provider and subject, and TOTP secret; sets
`anonymized_at` and `updated_at`; deletes every refresh-token row; and removes
every current organization-admin assignment for the account. It also deletes
invites the account claimed and any organization-request rows it submitted
(transient onboarding data without governance-retention value), leaving
unclaimed invites addressed to the same email untouched. It closes
each active membership by setting `valid_to` and `updated_at` to the erasure
timestamp while retaining the membership row, and inserts one immutable
`core.account-erased.v1` outbox event. The event contains only a stable event
UUID, schema version, retained Core subject UUID, and erasure timestamp. If the
event cannot be inserted, the whole transaction rolls back. No separate
admin-erasure history is stored. An organization may have no administrator.
Erasure is not blocked on replacement, and no route adds an administrator to an
existing organization: an unadministered organization keeps working for its
members, but nobody can open motions or change its units and residents. A known
gap, accepted for the evaluation (30/11). The transaction acquires no
family locks and performs no network call.

The Core implementation tracked by issue #60 owns the erasure-event schema,
atomic enqueue, replayable journal, and at-least-once dispatcher. The VMS
endpoint, tombstone, roster/ballot migration, VMS locking, and capability
policy are tracked separately by issue #81.

The issue #60 persistence migration changed
`refresh_tokens.user_id -> users.id` from `ON DELETE NO ACTION` to `ON DELETE
CASCADE` as defense in depth (`core/backend/prisma/schema.prisma`). Before that
migration, the schema rejected a hard delete with PostgreSQL `23503`; normal D11 erasure
retains the user row and explicitly deletes refresh rows in either case. Other
user-linked foreign keys keep their explicit relationship policies.

The `anonymized_at` migration conservatively maps the current runtime's
implicit state: existing rows with a null email are backfilled with
`updated_at`, then `created_at`, then the migration timestamp, while
non-null-email rows remain active. The current application already treats
email-null rows as inactive. In the same migration transaction, each mapped
row is normalized to the complete erased state: all other D11 personal and
credential fields are nulled, refresh rows and organization-admin assignments
are deleted, active memberships are closed at the mapped timestamp, and a
corresponding erasure event is inserted. After migration, a future OAuth flow
may deliberately create an active email-null account only by leaving
`anonymized_at` null.

The pseudonymous account ID, creation and erasure timestamps, memberships, and
governance relationships are retained as pseudonymous data. Closed membership
rows preserve unit and governance history but no longer affect future roster
snapshots or voting fallback. The retained records grant no Core authentication
or organization-administration authority. A nulled email may be registered by
a new account. The transaction does not search unlinked invite addresses or
arbitrary free text. User-facing and legal claims must preserve these
boundaries and the asynchronous Core-to-VMS convergence described below.

Core account erasure is irreversible. Core never clears `anonymized_at` or
reactivates the retained row. Registering the former email creates an unrelated
account with a new UUID and no link to the retained memberships or governance
history; the new account does not inherit the erased account's identity,
authority, or voting relationships.

I4 freezes a motion's eligible units and weights, not the Core-user identity
copied into VMS for authorization. Already-committed VMS roster roots remain
unchanged when that identity link is cleared because roster leaves contain only
motion ID, unit ID, and weight. Likewise, ballot leaves, proofs, receipts,
tallies, and decisions contain no Core-user identity; issue #35 removed the
unused `ballot_event.user_id` column without changing those artifacts.

The Core roster-snapshot transaction holds shared lifecycle locks for every
included account, acquired in UUID order, while it durably commits the snapshot
and its `OPEN` command (`core/backend/src/modules/motions/repository.ts`). The locks are released
before network delivery to VMS. If erasure acquires its exclusive lock first,
the closed membership is excluded; if the durable Core snapshot commits first,
erasure waits and that motion keeps its frozen roster even if VMS processes the
command later.

The frozen roster outcome is explicit. If erasure commits before the Core
snapshot, an owner-less unit is excluded from that and later motions. If the
snapshot commits first, the unit remains in that motion's headcount denominator
after erasure; if the weight-basis engine mode applies, its frozen weight
remains in that denominator instead. Erasure itself does not delete historical
ballot events or change the unit's current live ballot. Another authorized
co-owner may still replace or withdraw that ballot before sealing under D3.
Without a live ballot the unit contributes only to the applicable denominator.
This can make quorum harder to reach, but changing the denominator would
violate I4. Erasure does not assign a replacement voter for the unit.

Core delivers each `core.account-erased.v1` event at least once, always reusing
its event ID, to the VMS command `PUT /internal/v1/account-erasures/{event_id}`
(`vms/app/routers/erasure.py`). Delivery runs only when
`ERASURE_DELIVERY_ENABLED=true`; the default is `false`
(`docker-compose.base.yml`, `.env.example`). Each event is scheduled and
claimed independently; a blocked event never prevents later subjects from
being delivered. `pending` contains only deliveries eligible for retry.
Connection failures, timeouts, and a `503` lock error remain pending with
bounded backoff. A `204` becomes terminal `delivered`. Every `409`, `401`,
`403`, `422` and `500`, and any other unexpected answer, becomes `blocked`,
alerts, and requires operator resolution before explicit requeue
(`core/backend/src/modules/auth/vms-erasure-client.ts`). The delivery path never
sets `duplicate`; the status exists in the outbox and the recovery tool. Terminal rows are excluded from
normal claims, and monitoring reports pending, duplicate, and blocked counts
separately. No subject UUID or event payload is written to application logs.

The command uses its own ES256 erasure signing key, `typ=voting-erasure+jwt`
and `aud=account-erasure`. It is the third key pair next to the user and service
keys, so a leak of one cannot forge tokens for another; the `aud=open-seal`
capability is not valid for this operation.

The path event ID is a lowercase UUID. The request body is strict JSON with no
additional fields and exactly this versioned shape:

```json
{
  "type": "core.account-erased.v1",
  "schemaVersion": 1,
  "subjectId": "00000000-0000-0000-0000-000000000000",
  "erasedAt": "2026-08-11T10:00:00.000Z"
}
```

`subjectId` is a lowercase UUID. `erasedAt` must be a valid UTC timestamp
matching `YYYY-MM-DDTHH:MM:SS.sssZ` exactly; other offsets, precision, or
representations are rejected rather than coerced. VMS persists the validated
`erasedAt` string unchanged and compares the semantic tuple
`(type, schemaVersion, subjectId, erasedAtString)`, not parsed or reserialized
timestamps and not the original JSON bytes. Repeating the same event ID and
tuple returns `204`. The same event ID with a different tuple returns
`409 { "detail": "event_id_conflict" }`. A new event ID for an already
tombstoned subject returns
`409 { "detail": "subject_already_erased" }`. Core must preserve event IDs
during retries and restore replay.

VMS processes the command idempotently in one transaction. It records a
durable erased-subject tombstone, clears every matching
`roster_entry.user_id`, and retains each row's motion ID, unit ID, and weight.
The prerequisite VMS migration makes that identity column nullable, adds a
subject lookup index, and drops `ballot_event.user_id` (issue #35). Exact
event replay returns `204`; conflicts return the machine-readable `409` reasons
defined above. The tombstone also normalizes later or retried motion-open
commands so an older roster command cannot reintroduce the erased subject. An
open-command idempotency comparison treats a tombstoned incoming subject as
null while still comparing the frozen unit and weight.

VMS must provide two observable serialization guarantees: once it acknowledges
the erasure event, no later ballot from that subject can commit; and a cast or
withdraw request whose `exp` plus verification leeway passed while waiting
cannot commit. It therefore establishes roster authority and temporal validity at
its serialization point, not only when parsing the request. Motion-before-subject
locks and holding the subject lock through ballot commit are the current
proposal for issue #81, not a settled implementation requirement; the VMS
developer may use another design that proves the same guarantees and avoids
deadlocks.

VMS capability JWTs are verify-only and are never cryptographically revoked.
Core stops issuing new user capabilities after account erasure. Existing JWTs
remain cryptographically valid until `exp` plus verification leeway, but after
the VMS tombstone is applied they no longer resolve a roster authorization and
therefore fail generically. Before VMS convergence, exposure is bounded by the
user-capability profile. Core requires `iat`, issues `exp - iat` of at most 300
seconds, and refuses to sign a longer token. VMS independently requires `iat`
and rejects `exp - iat` greater than 300 seconds. With the existing 30-second
verification leeway, the maximum effective acceptance window is 330 seconds.

Issuing a VMS user capability is an authority-bearing operation even though
signing does not write application data. The issuer holds the subject's shared
Core lifecycle lock through the active-state and authority checks, and releases
it before JWT signing (`core/backend/src/modules/motions/ballot-authorization.ts`).
If erasure wins that lock race, the checks refuse and signing does not occur. If
erasure commits after the checks and before signing, that one token is still
issued and follows the bounded convergence behavior above.

The Core erasure event is both an outbox item and an immutable replay journal;
delivery metadata may change, but its event ID and payload never do. Delivered
events remain requeueable after a VMS restore. Under the pre-MVP policy, Core
events and VMS tombstones are retained indefinitely because delayed-command and
restore horizons are not yet bounded. Before any backup or PITR is enabled, an
authoritative erasure journal must be retained outside the rollback domain
shared by Core and VMS so a coordinated restore cannot resurrect identities.

The platform operator is a Core account listed in `SUPERUSER_USER_IDS` (D10).
It has no screen: from a terminal on the server it signs in through Core's
login endpoint and calls the review routes with the token it gets, through a
second nginx server on port 9443 that is published on `127.0.0.1` only
(`infra/nginx/nginx.prod.conf`, `docker-compose.prod.yml`; #247). That server
passes five routes, each with one method (`POST /auth/login`, `POST /auth/logout`,
`GET /auth/me`, `GET /organization-requests`, `PATCH /organization-requests/{id}`),
and answers 404 to every other path. `make superuser` opens that session. The
rest of Core's API stays behind the frontend. Core applies the same active-account check as for any account, so
erasing that account ends its review authority. The `super_user` table only
records which accounts have reviewed requests; it is not a separate login.

Every protected Core request rechecks the active-account predicate after JWT
verification. Any transaction that authorizes a mutation through a Core
account must hold that actor's shared user lifecycle lock from the active and
authority checks through commit. A role or session grant targeting an account
must lock the target user and recheck active state before insertion; operations
locking multiple users acquire those rows in UUID order. These rules prevent
administrative authority from committing or being recreated after erasure.
They make existing Core access JWTs unusable after erasure without adding a
token denylist; ordinary logout remains distinct and does not invalidate
issued access JWTs. Processing real personal data is additionally gated by
`DATA_RETENTION.md`.

---

**D12 — No delegation**

Per-motion vote delegation is dropped (30/11): no `delegation` table and no
planned feature.

---

**D13 — No direct messaging in MVP**

No private messaging, chat, or admin-to-unit formal notice system in v1.
See Growth Opportunities.

---

**D14 — Notification delivery**

Notifications are stored in the `notification` table, one per recipient
membership, and served by Core, so one created while a member was offline is
still there later. An open page also receives new notifications, and the
motion's status changes, live over WebSocket (#201): status changes go on a
channel shared by the organization's members, and a personal notification
goes only to its recipient. On reconnect the page catches up from the stored
rows. The channel
never carries a tally or turnout before the seal (I7). Not built: live updates
are out of scope for the evaluation (30/11), so no WebSocket channel exists. Notifications are not
sent by email, SMS or push; Core's only emails are account mails (D18).
(agreed 19/10)

---

**D15 — Search**

**Status (17/10):** bylaws are postponed, so search covers motions and residents only.
**Status (01/12):** not built. Core has no search route, and the frontend hides
search against Core.

A single global search endpoint across bylaws (clause text), motions
(title + description), and residents (name + unit identifier). Results
are typed and returned in a single ranked list. The frontend lands on a
dedicated search results page. Postgres full-text search
(`tsvector`/`tsquery`) is sufficient — no Elasticsearch for this
feature.

---

**D16 — RAG context**

**Status (17/10): dropped** for the evaluation: with bylaws postponed, RAG has nothing to read.

Two retrieval contexts fed to the local LLM (Ollama):

1. Current bylaws: latest active clause rows.
2. Building history: closed motion records (title, description, result,
   clause before/after if applicable).

The LLM answers resident questions in a chat UX. All residents can
access it. RAG retrieval is read-only — the LLM cannot trigger any
write operation.

---

**D17 — Closing and delivery failure handling**

**Decided 19/10, not built yet.** A scheduler or delivery failure never extends
voting. At/after the effective deadline, Core refuses cast/withdraw regardless of
stored status. Closing failure does not make a motion votable again (D1).

SEAL transport uncertainty and documented 503s, including insufficient funds,
remain pending with bounded backoff. They grant no automatic CANCEL or reopening.
No fixed retry count establishes remote quiescence. `409 motion is not open`
stops blind SEAL retry and requires validated lifecycle/history reconciliation.
401/unknown-motion 404, lost or conflicting roster/anchor, every 500 and malformed
success require operator review under the provider classifications (#212/#214).
OPEN replay cannot repair a lost on-chain roster anchor.

The infra operator checks the age of motions pending SEAL or result reconciliation
under the #190/#186 runbook, including retryable insufficient-funds cases. They
must not remain unnoticed as "Finalising results" indefinitely. The check cadence
and overdue-alert threshold belong to that runbook and remain to be specified;
monitoring/discovery is not implemented by this amendment. An alert never grants
extra cancellation or re-seal authority.

SEAL 200 supplies the decision anchor transaction, not the outcome. Persist the
receipt under the delivery fence; require matching validated tally evidence
before terminal status. A crash or tally transport failure resumes result
reconciliation from that receipt, not another logical SEAL command. Integrity
failure or contradictory evidence blocks finalisation for operator review.

`SEAL_FAILED` means operator-blocked closing/finalisation, even if the anchor
receipt exists. The infra operator repairs the cause and uses audited, fenced
recovery to resume the same operation/evidence. Organisation admins cannot
re-seal, reset history or restore OPEN. Alerts/notifications change no authority.
The new SEAL/result recovery path is not an existing CLI capability. See R1.

---

**D18 — Authentication credential boundaries**

Core stores login email in trimmed lowercase form and requires every
non-null email to be unique. Passwords are represented only by a password
hash. Registration creates an account; organization administration and unit
membership remain separate operations.

Password input is 8 through 128 Unicode characters, has no composition rule,
and is neither trimmed, lowercased, nor normalized. Core hashes passwords with
Argon2id v19 using 19,456 KiB of memory, two iterations, parallelism 1, a
random 16-byte salt, and a 32-byte output. Login performs the same dummy Argon2
verification for unknown emails and accounts without a password hash; these
cases and a wrong password share one `401` response. Accounts do not need a
membership to log in.

Core API access tokens are short-lived HS256 JWTs accepted only by Core. The
protected header is exactly `alg=HS256` and `typ=at+jwt`. The claims are
exactly `iss=agora-core`, `aud=agora-core-api`, UUID `sub`, `iat`, and `exp`;
the lifetime is 900 seconds and verification allows at most 30 seconds of
clock tolerance. Email, roles, memberships, organizations, panels, and units
are deliberately absent. The base64 `CORE_ACCESS_TOKEN_SECRET` must decode to
at least 32 random bytes; missing, weak, and placeholder values fail startup.
It is available only to Core and is distinct from frontend secrets and the VMS
ES256 capability-token keys.

Every successful login creates an independent refresh family with a fixed
30-day expiry. A refresh credential is 32 random bytes encoded as 43
characters of canonical unpadded base64url. Core stores only its
domain-separated SHA-256 digest; raw passwords and raw refresh credentials are
never stored or logged. Registration remains sessionless.

Refresh credentials are one-time values. A successful refresh atomically
revokes the presented generation and creates one successor with the family's
original expiry. Every transaction that writes `refresh_tokens` first takes the
relevant user lifecycle lock. If it also needs an existing family lock, that
lock is always acquired second; no future writer may skip or reverse the
user-to-family order. Session creation needs only the shared user lock. Rotation
and logout take shared user then family locks, and cleanup's read-only candidate
scan takes no lock before each selected family follows the same order. Shared
user locks keep independent families concurrent. D11 erasure takes only the
exclusive user lock, nulls account credentials, and deletes every refresh row
without waiting for family expiry. This global rule applies whether or not the
operation was authorized through a Core access token.

Presenting a revoked generation is replay: Core commits revocation of every
active generation in that family before returning the same generic `401` used
for unknown, expired, deleted-user, and anonymized-user credentials. Retained
ancestors provide replay detection through the fixed family expiry; scheduled
cleanup is a separate whole-family operation. D11 erasure is the deliberate
early-deletion exception.

Expired refresh families are removed as complete units by the scheduled
retention cleanup. Cleanup selects candidate families by walking the
`refresh_tokens` table in `family_id` order from a keyset cursor, in bounded
batches of 100, considering only families whose every generation is expired at
the strict `now >= expiresAt` boundary; a family with any future generation —
revoked ancestors included — is never selected and is left intact. Per family,
cleanup attempts the shared user lifecycle lock without waiting and then tries
the same family advisory lock used by rotation and logout, preserving the
user-to-family lock order. If any incompatible user-row lock is already held —
D11 erasure's exclusive lifecycle lock is one example — or another family
mutation holds the advisory lock, cleanup counts the family as busy, advances
the cursor, and retries it on the next pass. Under acquired locks it re-reads
every generation of the family and deletes all rows in one transaction only
when every generation is expired. Any other family-local transaction failure
increments the failed count and emits only a sanitized error type and code; a
single failing family never aborts the pass. The operation is idempotent across
concurrent workers: the family advisory lock serializes deletions, and a worker
that re-reads an already-removed family does nothing. Cleanup runs in-process
on a one-hour interval with a first pass at startup; the interval and batch
size are configurable through `REFRESH_CLEANUP_INTERVAL_SECONDS` and
`REFRESH_CLEANUP_BATCH_SIZE`, and shutdown stops the loop before database
disconnection. Logs report only processed, deleted, busy, failed, and
generation counts plus allowlisted failure metadata; cleanup never logs raw
credentials, token hashes, user IDs, family IDs, SQL parameters, or connection
strings. A separate confirmed-replay security event may include only the opaque
refresh-family ID for local diagnostics under `DATA_RETENTION.md`; it is never
enriched with user identity or credential data. Retention is bounded by the
fixed 30-day family expiry, and D11 erasure remains the deliberate
early-deletion exception. Schedule and batch defaults are owned by the Core
team and overridable per environment by the operator.

Logout accepts only the refresh credential, is idempotent, and revokes only
its current family. Other login families remain usable. Refresh-family
revocation prevents future refresh but does not invalidate Core access tokens
already issued; they remain valid through their normal 900-second lifetime and
clock tolerance.

Core remains a JSON token API and sets no browser cookies. The Next BFF
(`core/frontend/docs/FRONTEND-ARCHITECTURE.md`) exposes only a first-party
HttpOnly browser session: a JWT it signs with `JWT_SECRET` (HS256), unrelated
to Core's access tokens. That cookie also carries the Core access and refresh
credentials. It is signed, not encrypted, so whoever holds the cookie can read
them; page JavaScript cannot, because the cookie is HttpOnly. The tokens are
bearer credentials, not bound to a machine or a caller; what keeps them from
outside use is the production network boundary. Public nginx sends the public
port to the frontend alone and has no direct Core API route, the host's
loopback listener exposes only the selected superuser routes
(`infra/nginx/nginx.prod.conf`), and the BFF reaches Core over the private
Compose network. The tokens are still readable wherever the cookie is copied (a
log, a saved browser trace), and signing out cannot recall an access token
already issued: it stays valid for its 900-second lifetime plus the
verification clock tolerance (up to 30 seconds). The project accepts this
instead of server-side storage or an encrypted cookie: a stolen cookie already
carries the whole session, and public nginx offers no route on which the
tokens alone work. The development nginx also opens
`/api/core/` because the smoke tests call Core directly; it is not a production
route. The BFF must replace refresh credentials atomically, single-flight
refresh per session, and never blindly retry a failed `/auth/refresh` request.
Single-flight prevents concurrent local refreshes but cannot resolve a
lost-response ambiguity: if Core commits a rotation and its response is lost,
retrying the consumed generation is replay, revokes the family, and requires a
new login. Core provides no overlap window: a consumed generation is never
accepted again. The BFF covers one case on its side. For 60 seconds after a
refresh, a request that still carries the spent credential (sent with the old
cookie just before the new one arrived) gets the successor instead of spending
the old one again (`SUCCESSOR_GRACE_MS` in
`core/frontend/src/lib/auth/session.ts`). Signing out drops those successors.
The grace does not cover a lost Core response. The BFF and browser must never hold a
VMS service private key or broad service capability.

VMS accepts neither Core access tokens nor Core refresh credentials.
Core-to-VMS calls use the separate ES256 user and service capability-token
contracts enforced by VMS. Core family revocation does not revoke an already
issued VMS capability, and VMS has no JWT denylist or revocation endpoint.
User capabilities require the bounded lifetime and post-erasure authorization
semantics defined by D11.

**Email confirmation and reset** (agreed 19/10; contracts on #185, built under
#219). The 2FA part of this decision was dropped on 27/11 (#203), and #199
closed as not planned. After the evaluation, password-based accounts will
confirm their email before their first login. Core will enable enforcement
once the confirmation flow and the migration and rollout for existing
accounts have been reviewed (#218, 25/11).
Password reset goes by email and is offered only to confirmed
accounts; a reset does not confirm an email and ends every session. The
request routes give the same answer whether the account exists or not, and are
rate-limited per address. OAuth sign-in is deferred.

---

**D19 — Result and receipt visibility**

After the seal, the result is visible to the whole organization, including
how many units voted (not built yet: #231 adds the count to VMS's `/tally`).
No screen or API shows another unit's ballot or whether it voted, and nothing
is shown before the seal: no tally, no turnout. The published result can still
let members infer participation, and sometimes a choice: a count of 0 or of
every unit on the roster, a small building or a unanimous result can reveal
who voted. The result is not suppressed for that. The admin role never shows
how a unit voted; a person who is
also an owner or tenant reads their own unit's receipt through that role. A
receipt belongs to the unit:
every account on the unit's frozen roster can read it, and it shows the unit's
latest live ballot, whoever cast it, because VMS records ballots per unit, not
per account. (agreed 19/10 on #192)

---

## API

Voting engine and CRUD endpoints.
Request and response bodies are JSON.
All endpoints require authentication unless noted. Errors follow `{ "detail": "..." }` FastAPI convention.

Core paths use no proxy prefix when registered. The development nginx exposes
them below `/api/core`, for example `/api/core/auth/refresh`
(`infra/nginx/nginx.conf`). Production nginx has no `/api/core` route on the
public port; only the superuser server on `127.0.0.1:9443` opens five of them
(`infra/nginx/nginx.prod.conf`). The table contains implemented paths and
accepted contracts for upcoming paths. It lists the auth and erasure routes
only; Core's OpenAPI description (`core/backend/src/openapi.ts`) covers every
registered route, including `GET /notifications` and `POST /notifications/read`.

| Method | Path | Authentication | Contract |
|---|---|---|---|
| `POST` | `/auth/register` | Public | Creates a canonical email/password account and returns `{ id, email }`; no token or membership side effect |
| `POST` | `/auth/login` | Public | Starts an independent 30-day family and returns `{ accessToken, refreshToken, tokenType: "Bearer", expiresIn: 900, refreshExpiresAt }`, where `refreshExpiresAt` is ISO-8601; uses `Cache-Control: no-store` |
| `POST` | `/auth/refresh` | Refresh credential in strict JSON body | Atomically rotates one generation and returns the same token bundle with the unchanged family expiry and `Cache-Control: no-store`; invalid credentials return a generic `401` |
| `POST` | `/auth/logout` | Refresh credential in strict JSON body | Idempotently revokes the identified family and returns `204`; other login families and issued access tokens are unchanged |
| `GET` | `/auth/me` | Core access token | Returns the token subject's current identity and complete organization access: `{ id, name, firstName, lastName, email, organizations[] }`, with one organization entry per current organization access and every current `OWNER`/`TENANT` membership nested under its organization |
| `POST` | `/auth/account-erasure` | Core access token and current password in strict JSON body | For a password-backed account, synchronously pseudonymizes the token subject, closes active memberships, removes refresh sessions and current admin assignments, durably queues VMS erasure, and returns `204` with `Cache-Control: no-store` |

Missing access bearer credentials use the `Bearer realm="agora-core"`
challenge. Unreadable, expired, or otherwise invalid access tokens add
`error="invalid_token"`. Refresh failures do not return a bearer challenge.
An account-erasure password failure also returns no bearer challenge because
the accepted access token is not the failed credential.
Production nginx limits login and Server Action requests per client address
(`infra/nginx/nginx.prod.conf`, #230).

VMS also has this internal command, built under issue #81
(`vms/app/routers/erasure.py`):

| Method | Path | Authentication | Contract |
|---|---|---|---|
| `PUT` | `/internal/v1/account-erasures/{event_id}` | VMS service capability with `aud=account-erasure` | Idempotently records the erased-subject tombstone, clears matching roster identity links without changing units or weights, and returns `204`; conflicting reuse of an event ID returns `409` |

_Endpoint list to be completed as implementation progresses._

---

## S — Schema notes

---

**Units and temporal relationships**

Owner and tenant relationships are temporal membership rows:

```
membership(user_id, organization_id, unit_id, type, valid_from, valid_to)
```

`valid_to IS NULL` means currently active. When an owner sells or a tenant
moves out, the departing row gets `valid_to = now()` and a new row is
inserted.

`type` is exactly one of `OWNER` or `TENANT`. A user may hold memberships in
multiple units and organizations, but may hold at most one active membership
for a given unit. Organization administrator access is a separate
organization-level relation and may coexist with any unit memberships.

---

**Clauses**

```
clause(
id,
organization_id,
clause_number          -- string, e.g. "4.2" or "Annex A"
title,
content,
version,
parent_clause_id,      -- nullable FK → clause.id
status,                -- ACTIVE | SUPERSEDED | REPEALED
valid_from,
valid_to,
created_by_motion_id,  -- nullable FK → motion.id
created_at,
updated_at
)
```

`clause_number` is a string (not integer) to accommodate formats like
`4.2` or `Annex A`. Current bylaws view: `WHERE status = 'ACTIVE' ORDER
BY clause_number`.

---

**Motions and roster**

`motion` carries quorum and passing thresholds, motion type, scheduled
open/close timestamps, status, and all content fields (immutable after
`PUBLISHED`).

```
roster_entry(
id,
motion_id,
unit_id,
user_id,             -- nullable, mutable authorization link; not committed
weight
)
```

Written at the `OPEN` transition. `roster_commitment` is stored separately and
carries the Merkle root over `(motion_id, unit_id, weight)` leaves plus one
policy leaf, together with its `signature`, `preimage_version` and `anchored_tx`.
The roster's units, weights and decision rule are frozen; `user_id` may be
cleared by account erasure without recomputing the commitment.

---

**Ballot events**

```
ballot_event(
id,
motion_id,
unit_id,
choice,      -- yes | no | withdrawn
weight,
salt,
leaf_hash,
cast_at,
seq          -- insertion order
)
```

Append-only (`vms/app/models.py`). To change a vote, a new row is inserted.
The final vote for a unit is the `ballot_event` row with the highest `seq` for
`(motion_id, unit_id)` at seal time. `WITHDRAWN` does not count toward quorum or tally.

---

**Decisions**

```
decision(
motion_id,
outcome,
tally_yes,
tally_no,
quorum_met,
sealed_root,
signature,
preimage_version,
anchored_tx,
sealed_at
)
```

One row per sealed motion. `tally_yes` and `tally_no` are `numeric(18,4)`: a
tally sums weights, so it needs more width than any one weight carries.
`signature` covers the decision digest, which is rebuilt from this row rather
than stored, and `preimage_version` names the layout it was built under.

---

**Proposals**

```
proposal(
id,
organization_id,
submitted_by_membership_id,
title,
description,
status,          -- DRAFT | OPEN | CLOSED | ARCHIVED
archive_reason,  -- nullable, required on archive
archived_by_user_id,
created_at,
updated_at
)
```

```
proposal_reaction(
id,
proposal_id,
membership_id,
reaction,        -- boolean up/down representation
created_at,
updated_at
)

```

---

**Notifications**

```
notification(
id,
recipient_membership_id,
type,
title,
message,
payload,                 -- jsonb
read_at,                 -- nullable
created_at
)
```

Notifications are stored per recipient membership.

---

**Future-proofing: formal notices**

```
formal_notice(
id,
organization_id,
from_admin_account_id,
to_unit_id,
subject,
body,
attachment_id,       -- nullable
supersedes_notice_id,-- nullable FK → formal_notice.id
created_at
)
```

Not created in v1 migrations. Documented here so the table fits
naturally into the existing schema when built.

---

## Q — Open questions

_To be added as implementation surfaces new decisions._

---

## R — Risks

---

**R1 — Closing and delivery failure**

**Decided 19/10, not built yet.** Scheduler/provider/chain failure can delay
sealing or results but never extend voting. Retryable uncertainty keeps the same
operation/evidence; operator-class failures stop automatic progress for review.
SEAL receipt without a validated tally is pending finalisation, not a result.
Recovery is an audited, fenced infra-operator operation, not admin dashboard
re-seal. A first OPEN confirmation at/after close is a separate never-opened
operational error: no SEAL/result, then explicit operator cancellation (D1/D17).

---

**R2 — Operator trust limitation**
The Merkle commitment proves post-seal tamper-evidence only. It does not
prove that the roster or ballots were honest before the tree was built.
Documented in README. Partially mitigated by: audit trail visible to all
residents; roster published to all residents before voting opens so
eligibility is verifiable before any ballot is cast. Not built: Core serves no
roster to residents; each resident sees only whether their own unit is eligible.

---

**R3 — Clock skew on scheduled transitions**
If server time drifts, motions may open or close slightly off schedule.
Catch: all timestamps stored in UTC; scheduler compares against
DB-stored timestamps, not wall clock. Acceptable tolerance: seconds, not
minutes.

---

**R4 — PDF parsing accuracy**
Automated clause extraction from uploaded PDFs may produce incorrect
clause boundaries. Catch: admin verification step is mandatory before
clauses are committed to active bylaws. No clause row is created without
explicit admin confirmation.

---

## G — Glossary

| Term | Definition |
|---|---|
| **motion** | A formal proposal put to a vote. |
| **unit** | A single property (flat, lot) within an organization. The atomic voting unit. |
| **roster** | The frozen set of eligible units and their weights for a specific motion. A mutable account link may authorize a person to act for a unit but is not part of the frozen roster. |
| **roster_commitment** | A Merkle root over the motion, unit, and weight roster leaves plus one policy leaf, anchored on-chain before voting opens. Proves unit eligibility, weight and the decision rule were fixed before any ballot was cast. |
| **ballot_event** | An append-only record of a single vote action (cast, change, withdrawal) by a unit on a motion. |
| **leaf** | A single node at the bottom of the Merkle tree, derived from one ballot_event. |
| **salt** | 32 random bytes generated server-side at ballot submission. Included in the leaf formula to prevent brute-forcing the vote choice from the public leaf hash. |
| **receipt** | The data package given to a voter after sealing: their ballot preimage, Merkle inclusion path, every value the decision digest covers, and the server's signed digest. Allows client-side verification. |
| **seal** | The process of building the Merkle tree, computing the decision digest, signing it, and anchoring it on-chain when voting closes. |
| **decision_digest** | A SHA-256 hash over the motion id, both Merkle roots, the decision rule, the tally and the outcome. The value anchored at seal. |
| **signed_decision** | The decision digest, the server's secp256k1 signature over it, and the `preimage_version` the digest was built under. |
| **anchored_tx** | The blockchain transaction hash of an on-chain anchor call. |
| **tally** | The sum of weights per choice (yes, no) computed at seal time from the final ballot events. |
| **valid_from / valid_to** | Temporal bounds on a relationship row. `valid_to IS NULL` means currently active. |
| **CRUD layer** | Tables owned by the backend team: accounts, parties, units, ownership, occupancy, etc. |
| **governance layer** | Tables owned by the voting engine: motions, roster entries, ballots, decisions. |
| **proposal** | A resident-submitted idea or request, subject to community reaction but not formal voting. |
| **SEAL_FAILED** | Decided 19/10, not built yet: operator-blocked closing or result finalisation, not proof of failed anchoring. Voting stays unavailable; audited infra-operator recovery resumes the same operation/evidence. |

---

## Growth Opportunities

Features designed, discussed, and deliberately deferred. The schema and
invariants above are written to accommodate them without breaking
changes.

---

**Formal notices** _(D13)_
Admin-to-unit formal communication with full audit trail (I1). Table
structure documented in schema notes. When built: slots into existing
notification system as a new notification type backed by a
`formal_notice` row.

---

**Email / push notification delivery** _(D14)_
Notification rows already exist. Adding email or push requires only a
new delivery adapter reading from the `notification` table — no schema
change.

---

**Google OAuth2 sign-in** _(D18)_
Deferred on 17/10. When built, OAuth-only accounts need provider
re-authentication for erasure (D11).

---

**Commit-reveal voting**
Voter-side cryptographic commitment before the operator sees any vote.
Requires external wallet infrastructure (e.g. MetaMask) and a two-phase
voting window (commit period + reveal period). Closes the operator trust
gap described in R2. High UX cost for residents; appropriate for
higher-stakes governance contexts.

---

**Finance tracking**
Manually-entered income/expense ledger, public to all residents.
Append-only (I1). Connects naturally to motions (a passed budget motion
can reference resulting ledger entries).

---

**Automated PDF clause extraction**
OCR + LLM-assisted clause boundary detection on uploaded bylaws PDFs,
reducing manual admin verification effort. Builds on the existing PDF
upload flow (D8).

---

**Motion draft save and copy**
`DRAFT` state already exists. Copy creates a new `DRAFT` pre-filled
from an existing motion. Low-complexity addition once the motion
creation form exists.

---

**Proposal-to-motion soft link**
A non-enforced reference from a motion back to the proposal that
inspired it, visible on the motion detail page. Adds traceability
without coupling the two systems.

---

**Multi-condo account**
An account holding ownership or occupancy across multiple organizations.
Requires replacing the implicit single-org assumption in the auth layer
with an explicit org-selection step after login.

---

**CSV unit import**
Bulk unit creation from a spreadsheet. No schema change required.
Reduces onboarding friction for large buildings.
