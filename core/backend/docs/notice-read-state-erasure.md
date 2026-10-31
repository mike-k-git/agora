# Notice read-state erasure — #204 / #233

Implements [Eduardo's explicit D11 follow-up](https://github.com/mike-k-git/agora/issues/204#issuecomment-6340011499)
in `core/backend/**` only, based on corrected inactive #253 preparation `9cc989e`.
No shared policy document or VMS change. No publication migration is rewritten.

After validating credentials under the existing exclusive user-lifecycle lock,
the same erasure transaction clears `notifications.read_at` for notices linked
through **any retained membership of that user**, including ended tenures and
legacy linked notices. Existing unread rows remain unread. Another recipient's
notices, including a co-owner's, and unlinked legacy rows are not attributed to
the erased account and are untouched. No notice is deleted or reassigned; title,
message, payload, timestamp and publication journal/linkage stay unchanged.

The update precedes immutable erasure-event/delivery creation in the same bounded
transaction. A refused erasure changes nothing; a later outbox failure rolls back
read-state clearing as well as identity/session/standing changes. Existing notice
guards already permit changing `read_at`; no schema, grants or guards change.

Tests in `account-erasure-contract.test.ts` publish through the real publication
repository, include multiple units/co-owners and a tenure ended after publication,
then compare complete notice rows and journal rows. They cover retained evidence,
recipient isolation, existing unread/legacy/unlinked rows, bad credentials,
concurrent erasures and rollback after an immutable outbox insertion failure.

## Remaining real-user gates

There is no live notice-read/write route in this preparation. A future mark-read
writer must coordinate with the user-lifecycle lock and recheck active account
state; it must not repopulate read timestamps after committed erasure. Publication
already excludes erased recipients and replay must preserve the original set.
Restore quarantine must reapply all newer erasures, including read-state clearing,
before serving traffic. This branch does not implement restore infrastructure,
backfill already-erased historical accounts, public notification delivery or
consumer acceptance. Shared D11/retention/privacy wording needs its own authorized
owner-reviewed update before real users. Test accounts only remains in force.

## Verification

Local repository tools image, Node 24.18.0 / pnpm 10.14.0 / isolated PostgreSQL
18.6: **11/11** focused erasure-contract cases, **289/289** API/unit cases,
**282/282** full database cases, no failures or skips. All 14 migrations deployed;
source/test types, static migration parity, build, Prisma validation and no-drift
check pass. Three disposable-container controls independently remove clearing,
remove recipient scoping, or omit ended tenures; each fails the intended complete-
notice retention/isolation assertion. Tracked source is untouched by controls.

No live VMS, ELK/pipeline, restore rehearsal, BFF/browser, hosted-CI or deployment
acceptance is claimed. Normal DB suites ran; the separate whole-suite isolated-root
publication runner was not rerun for this change. No schema/shared artifact changed.
No push, merge or activation.
