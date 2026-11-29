# Flow cases — one catalogue for every test level

Each row is one rule the application must keep, with a stable ID. A test at any level names the ID it checks; the rule's wording and source live only here. The flow report (`make test-e2e`) reads this file and shows, per ID, which levels test it and the level B result.

## Glossary

- **Case ID** `S.N`: `S` is the step of the main flow (1–13, epics #185–#204), `N` the rule's number within that step, e.g. `2.5`. A new rule goes at the end of its step's list. IDs are never renumbered or reused; a rule that no longer applies is marked `retired`, not deleted.
- **Level**, appended to the ID when a test names it: `1.2-A`, `1.2-B`, `1.2-C`.
  - **A — Core inside its own process.** Core's tests under `core/backend/tests/` (`app.inject`, a database built per test). They prove internals: locks, races, migrations, edge cases. In #267's terms, supporting evidence.
  - **B — API through the real stack.** `tests/e2e/`: nginx → Core (→ VMS from step 6) on a throwaway stack, calling Core's API as the BFF does. #267's "API level".
  - **C — Browser.** The real pages and BFF in Chromium (#197, `core/frontend/e2e`). #267's "browser level". Built for steps 1–3; how to add a case: `tests/e2e/README.md`.
- **Which tests carry an ID**: a test that checks a rule of this catalogue names its ID and level (`2.5-A`), in its test name. Tests of internals with no rule here (locks, retries, helpers) carry none, and a rule is added here first, never invented in a test. Several tests may name the same ID and level; that cell is PASS only if all of them pass. Level A IDs are added to Core's own tests in a separate Core change, never by renaming tests in bulk; until then the A column reads NOT_RUN.
- **#267**: the matching ID in the acceptance proposal `core/backend/docs/synthetic-flow-acceptance.md` (F01–F10 per step, V/O vote oracles, R fault cases). Kept as an alias so both documents point at each other.
- **Results** (as agreed in #267): **PASS** every assertion held; **FAIL** an assertion was violated; **BLOCKED** the check could not run (route not built, setup failed, an earlier journey checkpoint failed); **NOT_RUN** not attempted; **NOT_IN_SCOPE** not part of this flow.
- **Check** (levels A and B): starts from an empty database plus only the records it needs, so one broken rule never hides another.
- **Journey** (level B, `tests/e2e/flow.test.mjs`): the same people and data carried through every step from the superuser alone; it proves the steps connect. Each checkpoint names the IDs it exercises.
- **Sources**: RFC sections (`RFC.md`), `core/frontend/docs/BACKEND-CONTRACT.md` (BC), the epics.

## Step 1 — Accounts: sign up, log in, profile (#185 · #267 F01)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 1.1 | Registering creates an account and stores the email trimmed and lower-cased | RFC D18 | F01 |
| 1.2 | An email already registered cannot register again | RFC D18 | F01 |
| 1.3 | A password under 8 characters is refused | RFC D18 | F01 |
| 1.4 | Login returns a Bearer token bundle (15-minute access token, refresh credential, `no-store`) | RFC API table | F01 |
| 1.5 | A wrong password and an unknown email get the same 401 | RFC D18 | F01 |
| 1.6 | `/auth/me` returns the signed-in account; a new account has no organisation | RFC API table | F01 |
| 1.7 | Refreshing rotates the credential; replaying an old one revokes its whole family | RFC D18 | F01 |
| 1.8 | Logout ends the session: its refresh credential stops working | RFC API table | F01 |
| 1.9 | The account's profile and settings can be read and changed | BC §2.5; #261 | F01 |
| 1.10 | The Privacy Policy and Terms of Service pages exist (`/privacy`, `/terms`) | subject, mandatory part | F01 |

## Step 2 — Organisation requested and approved; units and invites (#186 · #267 F02)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 2.1 | A signed-in person requests an organisation; the request is PENDING | RFC D10 | F02 |
| 2.2 | Someone who is not the superuser cannot review a request | RFC D10 | F02 |
| 2.3 | The superuser approves a request; the requester becomes the organisation's admin | RFC D10 | F02 |
| 2.4 | The superuser rejects a request with a reason; no organisation is created | RFC D10 | F02 |
| 2.5 | The admin adds units; a unit number is unique in the organisation (409 on a repeat) | RFC D10 | F02 |
| 2.6 | The admin invites an owner and a tenant to a unit; each invite is PENDING and carries a claim token | RFC D10 (Invites) | F02 |
| 2.7 | The admin can revoke an invite; a revoked invite cannot be claimed | RFC D10 (Invites) | F03 |
| 2.8 | Someone outside the organisation sees it as missing (404), not forbidden | BC §3.3 | F02 |
| 2.9 | The superuser lists requests with their status | RFC D10 | F02 |
| 2.10 | The admin deletes an organisation that is an empty shell; its units, invites and admin assignments go with it, and anyone else gets 404 and nothing changes | RFC "Organization deletion" (19/10) | — |
| 2.11 | An organisation with any membership, even an ended one, is not deleted: 409 and nothing is removed | RFC "Units" (memberships are never deleted) | — |
| 2.12 | An organisation with a motion past DRAFT is not deleted: 409 and nothing is removed | RFC "Organization deletion" (19/10) | — |
| 2.13 | Deleting an organisation also deletes the attachments of its draft motions, except an attachment another motion still uses, which stays | RFC I1 | — |

## Step 3 — Invitee joins a unit (#187 · #267 F03)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 3.1 | The invited owner claims the invite and becomes OWNER of the unit | RFC D10 (Invites) | F03 |
| 3.2 | The invited tenant claims the invite and becomes TENANT of the unit | RFC D10 (Invites) | F03 |
| 3.3 | A claimed invite cannot be claimed again | RFC D10 (Invites) | F03 |
| 3.4 | An account with another email cannot claim the invite | RFC D10 (Invites), #219 | F03 |
| 3.5 | `/auth/me` shows a resident's role and unit, and no admin rights | RFC API table | F03 |
| 3.6 | The admin sees every member of the organisation | BC §2.1 | F03 |
| 3.7 | A resident cannot read the member list or change units | BC §2.1, §3.3 | F03 |
| 3.8 | The admin's invite list shows each invite's status (PENDING → CLAIMED) | BC §2.1 | F03 |
| 3.10 | A member of one building joins another with an invitation code, reached from Settings; afterwards they hold both buildings | RFC D10 (Invites); #412, #417 | F03 |
| 3.11 | An invite to an address written in capitals is claimed by the account with the same address in lowercase | RFC D10 (Invites), #424 | F03 |

## Steps 4–9 — no cases yet

The PR that builds a step adds its cases here and its level B checks in `tests/e2e/steps/` (epic DoDs). #267 aliases: 4 draft F04, 5 publish/open F05, 6 voting F06 (V01–V06), 7 closing/results F07 (V07–V09, O01–O05), 8 verify F08, 9 notices/history F09. Fault cases R01–R20 attach to the step they break.

## Step 10 — Account export and erasure (#195 · #267 F10)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 10.1 | A signed-in resident gets a readable, private JSON export with their ended tenures and unit ballots. Core requests a completion notice after preparing the export. | #124, #195 | F10 |
| 10.2 | Export requires authentication and rejects caller-supplied account selectors. An erasure that commits during the export prevents release of the file and the notice. | #124, Core account export contract | F10 |
| 10.3 | When VMS cannot supply the ballot data, export returns a retryable 503 without an attachment or a completion notice. | #124, Core account export contract | F10 |
| 10.4 | Deletion with the wrong password returns a generic 401 and leaves the account and its session usable. | RFC D11, #195 | F10 |
| 10.5 | Deletion with the current password returns an empty 204 with `no-store`. The old login, access token and refresh credential are refused after deletion. | RFC D11, #195 | F10 |
| 10.6 | Core commits pseudonymization, removal of credentials and live standing, and one immutable erasure event with durable delivery state together. It retains ended tenure and clears personal notice read timing. | RFC D11 | F10 |
| 10.7 | The deletion notice is sent after commit, outside the user transaction, and contains no confirmation link. | RFC D11, #195 | F10 |
| 10.8 | A stalled or failed SMTP send leaves deletion committed and the HTTP 204 unchanged. | #195 | F10 |
| 10.9 | The running Core worker delivers the original erasure event to VMS. Exact replay leaves one matching tombstone, and delayed or replayed OPEN cannot restore erased roster links or change frozen units and weights. | RFC D11, #151, #195 | F10 |
| 10.10 | After erasure, the retained tally, unit receipt and proof still verify. A ballot cast before erasure keeps its original choice and weight when sealed afterward. | RFC D11, #193, #195 | F10 |
| 10.11 | Core deletion and notice diagnostics exclude the synthetic email, password and access token. Real-stack logs and browser evidence also keep synthetic personal data and credentials out of the report. | DATA_RETENTION.md, #195, #197 | F10 |

Level A source mappings identify existing Core tests. The default flow runner runs API tests only, so database-only mappings stay `NOT_RUN` in that run. The [disposable erasure run](https://github.com/mike-k-git/agora/issues/195#issuecomment-7070797660) covers replay, delayed OPEN and proof preservation with an in-process Core and live VMS. Its result is separate from the level columns. Level B and C are `NOT_RUN`. Deployed erasure acceptance under #195 and evaluation activation remain pending.

## Steps 11–13 — out of scope

Deploy, monitoring and clean clone are `NOT_IN_SCOPE` for this catalogue.
