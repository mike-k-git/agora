# Inactive ballot database authorization — #191

24 October 2026. Local preparation on `prep/191-ballot-db-authorization`, based on publication/OPEN
integration `55bd266` and the unchanged inactive client `527bdfa` (locally composed
as `3cb1427`). No public Core/BFF request shape or runtime registration is added.
Writable scope is `core/backend/**`; no migration, schema, auth policy, provider
wire/retry contract, shared fixture or frontend change.

Accepted boundaries:

- [#132 contract v2 and approval](https://github.com/mike-k-git/agora/issues/132#issuecomment-5850418801).
- [#191 Core authority proposal](https://github.com/mike-k-git/agora/issues/191#issuecomment-6244293028).
- [#213 accepted action/retry qualifications](https://github.com/mike-k-git/agora/issues/213#issuecomment-6249442236).
- [Combined publication/confirmation evidence](core-publication-open-integration.md),
  [#210 first slice](open-confirmation-first-slice.md), and the existing
  [user capability policy](vms-user-token-policy.md).

## Trusted internal seam

`createBallotAuthorizationRepository(prisma).authorize` fits the existing action
service callback. The future route must derive `userId` from an authenticated
principal, never a browser-supplied user/panel field. This repository validates
and captures the three explicit UUIDs before awaiting; it returns only the stored
immutable `closesAt`, after committing and releasing all transaction/row locks.
It neither signs nor sends, logs, queues or stores a ballot, choice or receipt.

Authorization requires:

1. An existing non-erased account and that exact motion/unit/user tuple in the
   immutable roster. Admin standing alone, pending invitations and a membership
   created after freeze grant nothing. A separate frozen resident right survives
   administrator standing. Current membership expiry does not silently amend the
   frozen electorate; #224 changes remain deferred.
2. Core OPEN, stored opening reached, and a delivered OPEN command with a valid
   receipt hash, first-confirmation timestamp and `first_confirmation_timely=true`.
   The native SQL timestamp must also be at/after freeze, no later than the current
   DB clock, and strictly before the immutable close. Status, hash or boolean alone
   cannot classify unknown or inconsistent historical evidence. Requeued or blocked
   commands fail closed even when historical confirmation survives.
3. No cancellation metadata (including partial legacy metadata), durable operator
   cancellation intent, or SEAL/CANCEL command in any delivery state. A failed or
   pending stop command is not permission to resume voting.
4. A post-wait DB sample strictly before the whole-second conservative cutoff used
   by the existing signer. Fractional tails never extend the effective deadline.
   The service separately rechecks its clock after signing/before HTTP.

No publication event is fabricated or required for a genuine legacy motion that
otherwise has accepted confirmation evidence. Core metadata visibility and ballot
authority are separate concerns; this module does not change catalog reads.

## Locks, races and refusals

The short READ COMMITTED transaction uses existing bounded lifecycle timeouts.
It takes a shared motion lock, then shared user-lifecycle lock, then shared OPEN
command lock. It never holds a user while waiting for a motion already owned by
publication/freeze. Immutable roster reads need no live-membership/advisory lock.
The final proof query runs **after all waits**, not at transaction/discovery time.
The command lock also serializes a terminal requeue that does not update motion.

All supported stop/closing writers must take the motion lock before inserting
intent or changing lifecycle. The shared motion lock serializes this preflight
with those writers. Direct SQL that ignores the writer protocol is not a new
concurrency guarantee: in particular, an FK lock alone does not serialize absent
SEAL/CANCEL rows. Future closing writers and route integration must retain and
test that protocol.

This is a point-in-time check, not a remote reservation. Erasure, cancellation or
close can occur after commit and before VMS receives the action. No Core lock spans
signing/HTTP; VMS remains authoritative. The accepted 401 retry invokes the entire
repository again, for identical identity/action and original deadline, once only.
A terminal 403 repeats authority checks without another signature/send. Ambiguous
transport outcomes are not replayed. #214 lifecycle/unknown-outcome reconciliation
remains a runtime prerequisite.

Missing/foreign/erased or malformed targets use the existing closed
`access_refused` reason. An authorized frozen caller with unavailable evidence gets
`motion_unavailable`; an otherwise usable motion past cutoff gets `deadline_reached`.
These are internal codes, **not approved public status/DTO/error mappings**.
Lock timeouts retain `UserLifecycleTimeoutError`; the current action wrapper maps
unexpected preflight failures to sanitized operator handling and sends nothing.
No automatic retry or public 503 policy is added here.

## Evidence and remaining gates

`tests/database/ballot-authorization.test.ts` exercises canonical publication and
real scheduled freeze/accepted OPEN completion, multi-unit/co-owner authority,
pending invites/admin-only refusal, post-freeze membership changes, D11 erasure,
unknown/late/inconsistent confirmation, stop evidence, actual row-lock waits,
fractional cutoff, bounded failures, target capture and the actual client/service/
signer composition with simulated VMS responses. Core rows remain unchanged after
successful cast/change/withdraw responses; receipts remain ephemeral.

Short-window legacy fixtures are seeded before publication migration, never by
editing a published schedule or disabling a guard. Deliberately inconsistent
imported evidence cases are named separately from real completion tests. A bare
operator-intent insert tests conservative evidence handling, not acceptance of a
public cancellation API or a new operator route.

Seven disposable-copy negative controls failed at the intended assertions: missing
frozen-unit checks, missing active-account checks, missing SEAL fence, missing
timeliness flag, missing native timestamp comparison, transaction-start instead of
post-wait clock, and removed conservative deadline refusal. Mutations were confined
to a separate runner copy and restored after each case. Tracked source was untouched.

Initial fixture attempts omitted required completion metadata when setting terminal
command state; the database correctly refused them. The fixture was corrected to
preserve the existing completion constraint. Malformed receipt insertion is rejected
by the existing receipt constraint and the test asserts that exact guard; it does
not disable the guard to exercise a state the installed schema forbids.

Combined local verification, Node 24.18.0 / pnpm 10.14.0 / PostgreSQL 18.6:

- `pnpm typecheck`: source/test types and static publication migration parity pass.
- `pnpm test`: **285/285** API/unit tests, no skips.
- `pnpm test:db`: **281/281** database tests, no skips.
- `pnpm test:db:publication`: **281/281** isolated-root database tests, no skips.
  Explicit historical probes still use their named old schema baselines.
- All 14 existing migrations deployed to a fresh database; no migration was added.
  Build, Prisma validation and schema/database no-drift checks pass.
- Final test-only change replaced an erasure-queue scheduling delay with an assertion
  that both database waiters are present. Source/test typechecking and all **26/26**
  focused database cases passed again on that final fixture. The full-suite totals
  above precede only this test synchronization adjustment; implementation is identical.
- Normal runner and restored negative-control implementation match tracked source
  byte-for-byte. Dependencies, generated client/build and mutations stay in tmpfs.
  Prisma emitted libssl-detection warnings; the listed checks completed successfully.

Local evidence is not provider/browser acceptance. No live VMS, browser,
deployment-host or hosted-CI checks were run. Exact-head independent Core review of #210, the later
migration/integration and this slice remains necessary. Public authenticated routes,
BFF/error/no-store/privacy mapping and owner acceptance, #214 reads, closing/tally/
guarded CANCEL completion, deployed #161/provider acceptance, and cross-service
browser flows still gate activation. Retention/restore/privacy and test-account-only
restrictions remain. Hosted smoke stays disabled due to exhausted credits. No
OAuth/enhanced-login dependency, real-user launch, push or public merge is authorized.
