# Publication journal coverage and cleanup audit — #233

21 October; preparation baseline `647e769`, main `fdd8c4a`. This changes tests
and Core documentation only. Candidate SQL, production Prisma schema/migrations,
runtime routes/workers/signers, VMS contracts and policy decisions are unchanged.

## Remote refresh included issues, not just PRs

Reviewed recent repository activity and the bodies/comments of #175, #168, #157,
#189, #190, #186, #197, #204 and #224. Main has not advanced. No new publication
schema/retention decision was present. #175 records VMS/infra ownership of Anvil
`--quiet` and its logging/health/deployment checks; it is not implemented here.
The issue roadmap still separates synthetic evaluation, two-level flow acceptance,
operator runbooks and the real-user privacy/retention gate. #224 remains deferred.

Also observed revised #220 `1439bb1` and #221 `7992445` with owner requests to
re-review their post-seal inference/privacy wording, plus #234's development
server-action logging fix. These are separate review tasks, not implicit new
approval of #233 or changes included in this test-only work.

## Journal schema classification

The suite now has 28 journal cases. Schema selection is explicit in its helpers;
the root suite's test profile does not disguise a nested old-schema database.

| Cases | Schema and purpose |
| --- | --- |
| 18 runtime cases | Deployed migrations plus candidate SQL before ordinary setup. Complete DRAFTs publish through the real attributed repository; later completion/cancellation appends history. |
| 4 legacy-boundary cases | NULL/old status matrices and unknown historical publication are seeded before candidate upgrade, then read/mutated/tested under candidate guards. |
| 2 historical-data upgrade cases | Invalid old draft-with-history and partial cancellation metadata are seeded before #170, then both journal and candidate SQL are installed before preservation/refusal assertions. |
| 4 historical-only regressions | #170 upgrade preservation, bounded upgrade-lock failure/retry, DDL rollback, and the original pre-publication-schema parent-key substitution race. These intentionally test the historical migration/schema. |

The four historical-only cases are not counted as current-runtime acceptance.
The parent-key attack is no longer a reachable setup under the candidate I3 guard:
a new parallel candidate-schema race asserts that changing the published parent
ID is refused while a history insertion waits. After rollback releases the lock,
the insertion can only attach to the unchanged parent. The old regression remains
to protect the older journal migration rather than being skipped or weakened.

## Runtime assertions retained and strengthened

- Genuine publication evidence is retained in every completion test. Expected
  journal sequences include the publisher's DRAFT -> PUBLISHED row; retry, blocked,
  cancelled and stale completion assertions compare against that full baseline.
  No history is deleted or filtered out to recover an old zero-row expectation.
- Successful/concurrent OPEN completion appends exactly one worker transition;
  replay appends nothing and never reopens a newer closed motion. Durable CANCEL
  intent and expired fences retain the original history unchanged.
- Journal INSERT failure rolls back provider receipt, command completion, delivery
  observation and motion status, preserving publication. The synthetic rejecting
  CHECK is NOT VALID only so existing publication survives installation; it still
  rejects new rows. Removing that test-only CHECK restores normal operation.
  No production constraint is removed or disabled.
- Nested actor context uses later OPEN/sealing/result transitions rather than an
  obsolete IN_PROGRESS -> worker-PUBLISHED setup. Valid publication records the
  real publisher. An invalid actor still gives the original FK error and rolls
  back; a new NULL-actor publication is refused, while NULL worker completion is
  valid. Pooled-connection context restoration and actual D11 attribution survive.
- Trigger time is still sampled after a real lock wait, now through actual
  publication. Legacy unknown history, database precision, deletion boundaries,
  write-once cancellation metadata and concurrent cancellation assertions remain.

These raw later-status writes test journal persistence/attribution, not an
implemented SEAL/finalisation/cancellation API or new operational authority.

## Cleanup audit

The remaining trigger-disabling cleanup was in `account-erasure-contract.test.ts`:
erasure event/delivery deletion and delivery-attempt deletion. All ten cases now
use upgraded per-case databases and dispose of the whole generated database.
Replica/control clients use that same URL and disconnect before the owning
database is dropped. No protected event, attempt, notice or journal is deleted
just to clean a fixture.

The shared candidate-database helper checks all noninternal triggers are enabled
and that nine required journal/publication guard triggers still exist and are
enabled before disposal. Historical journal fixtures also check trigger enablement.
The pre-upgrade seed callback can resolve its disposable URL, but it still runs
before candidate SQL exists; it is not an after-upgrade legacy bypass.

Static scan of the complete `core/backend/tests` tree finds no DISABLE/ENABLE
TRIGGER, `session_replication_role`, TRUNCATE or DROP TABLE commands. Remaining
DDL cleanup was classified:

- Seven DROP TRIGGER statements remove only synthetic `test_*` pause/failure
  triggers. Their functions and the two test-added rejecting CHECKs are likewise
  removed; none is a production guard.
- Fencing migration probes drop their own randomly named scratch schemas after
  resetting `search_path`; they do not drop the public or candidate schema.
- Publication, journal and erasure migration helpers drop only their generated
  disposable databases. The normal root candidate runner drops its generated DB.
- Ordinary non-history fixture deletion remains for unrelated auth/membership
  cases; current-root compatibility runs exercise it with candidate guards active.

This is a source/fixture audit, not proof against a database owner disabling or
forging constraints, nor verification of production teardown/retention/restore.
No production grant hardening or notice purge has been implemented.

## Verification boundaries

The focused upgraded journal + erasure run passes 38/38 tests with both TypeScript
checks. Full normal and candidate-root results are recorded in the compatibility
note after the final run. Historical tests remain explicitly classified above;
there is no claim that every nested database has the same schema version.

Production migration representation, production-sized fanout/lock evidence,
schema-owner/retention decisions and frontend acceptance still precede promotion
and activation. #197's frontend/live-stack flow evidence is separate from these
Core tests. Nothing is merged or activated by this audit.
