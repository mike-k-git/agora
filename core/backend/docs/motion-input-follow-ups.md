# #159 input follow-ups

Core-only follow-up to [Eduardo's review](https://github.com/mike-k-git/agora/pull/159#pullrequestreview-5618756789).
Based on corrected inactive #253 preparation `9cc989e`, not a change to #159's
approved remote head. No route activation, frontend or shared-contract edit.

Implemented: one shared HTTP/domain text definition rejects U+0000 in ordinary
motion title/description on POST/create and PATCH/update. PostgreSQL cannot store
this character; return the existing sanitized invalid-input 400 rather than an
unexpected persistence 500. Reject, never silently strip. Existing trimming,
title length, Unicode, newline/tab and literal backslash-escape behavior remains.
Tests cover HTTP rejection before repository access, direct domain rejection,
actual PostgreSQL no-partial-write behavior, and valid-text preservation.

## Decisions still requiring consumer agreement

- Proposed description write limit: **2,000 characters**, consistent with existing
  Core rejection-reason limits and Eduardo's suggestion. Agree units, boundary
  behavior and frontend validation before implementing it. Do not retroactively
  invalidate reads of existing longer descriptions. This branch intentionally
  retains the accepted uncapped description rule; it does not claim to solve the
  large-list response-size concern.
- Corrupt-list-row behavior remains fail-closed. Skipping rows would change list
  semantics, require an explicit partial-result policy and safe diagnostics, and
  require cursor advancement from the last scanned rather than returned row.
  Agree it first; never silently change the accepted list contract or emit field
  values. No account/organization-wide NUL validation sweep is implied here.

## Verification

Local repository tools image, Node 24.18.0 / pnpm 10.14.0 / isolated PostgreSQL
18.6: **44/44** focused domain/HTTP/DB catalog tests, **291/291** API/unit tests,
**282/282** full database tests, no failures or skips. All 14 migrations deployed;
source/test types, static migration parity, build, Prisma validation and no-drift
check pass. Two disposable-container controls remove the shared NUL check and
independently fail the domain and HTTP regressions at their intended assertions.
An initial TypeScript inference error in the new DB test was fixed with an explicit
response type before the complete successful rerun. No browser, live VMS, hosted
CI, deployment-host or broader-text-field acceptance is claimed.

Independent review, consumer acceptance
and all existing activation/privacy gates remain in force. No push or merge.
