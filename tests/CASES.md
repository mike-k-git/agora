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
| 3.9 | The admin's dashboard shows, per building, its units (occupied, vacant), residents (owners, tenants) and pending invites, read from Core | BC §2.5; `dashboard-screen.tsx` `Estate` | F03 |
| 3.10 | A member of one building joins another with an invitation code, reached from Settings; afterwards they hold both buildings | RFC D10 (Invites); #412, #417 | F03 |
| 3.11 | An invite to an address written in capitals is claimed by the account with the same address in lowercase | RFC D10 (Invites); `CONTRACTS.md` Invitations (email lowercased); #424 | F03 |

## Steps 4–9 — motions (proposed)

Rows proposed ahead of the owners' PRs (#188–#194); the PR that builds or changes a step may reword its rows. Notifications, proposals and search are not covered by this catalogue. Fault cases R01–R20 attach to the step they break.

## Step 4 — Motion drafts (#188 · #267 F04)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 4.1 | The admin creates a motion; it is saved as DRAFT and nothing else happens (no publication, no notices) | MH §1; BC §2.2 | F04 |
| 4.2 | A voting window under 30 minutes is refused; exactly 30 minutes is accepted | RFC D1 (Window and admission); MH §1 | F04 |
| 4.3 | Thresholds are four-decimal ratio strings: passing above 0 up to 1, quorum 0 up to 1; other values are refused | MH §1 | F04 |
| 4.4 | The admin edits a draft; the organisation cannot be changed | MH §1 | F04 |
| 4.5 | Drafts are admin-only: a resident neither lists nor reads one (404) | MH §1 (scopes, errors) | F04 |

## Step 5 — Publish and open (#189 · #267 F05)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 5.1 | Publishing a draft makes it PUBLISHED with a publication time; it does not open voting | RFC D1; MH §1 | F05 |
| 5.2 | A published motion cannot be edited (409) | RFC I3; MH §1 | F05 |
| 5.3 | Members of the organisation read a published motion; it carries no vote, turnout or result fields | MH §1; BC §2.2 | F05 |
| 5.4 | Voting opens only when VMS confirms OPEN with the roster (eligible units and weights) frozen; reaching the opening time alone does not open it | RFC D1, I4 | F05 |
| 5.5 | The vote type decides who votes for a unit: OWNER_VOTING the owner only; TENANT_VOTING the tenant, or the owner when the unit has no tenant | RFC D2 | F05 |
| 5.6 | The admin cancels a PUBLISHED or OPEN motion before close; it ends CANCELLED_BY_ADMIN with no result | RFC D1 (Cancellation) | F05 |

## Step 6 — Cast (#191 · #267 F06, V01–V06)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 6.1 | A resident with frozen authority for a unit casts YES or NO for it while the motion is OPEN and gets an action receipt | RFC D5; BR | F06 |
| 6.2 | A unit has one ballot: casting again replaces the earlier choice, whichever authorised account casts it (latest wins) | RFC D3 | F06 |
| 6.3 | A unit can withdraw its ballot and cast again while OPEN; a withdrawn unit counts toward neither quorum nor tally | RFC D5 | F06 |
| 6.4 | A ballot for a unit the account has no frozen authority for is refused (403) | BR | F06 |
| 6.5 | No ballot is accepted before OPEN or at or after the close time | RFC D1 (Window and admission); BR | F06 |
| 6.6 | While the motion is OPEN nobody, the admin included, sees a tally or turnout | RFC I7, D19; BC §3.5 | F06 |
| 6.7 | Membership changes after OPEN change neither eligibility nor weight for that motion | RFC I4 | F06 |

## Step 7 — Close, seal and results (#192 · #267 F07, V07–V09, O01–O05)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 7.1 | At close the motion is sealed: quorum met and YES ≥ passing threshold × (YES + NO) gives CLOSED_YES, otherwise CLOSED_NO (at 50% a tie passes); with no YES or NO weight (no live ballot) it is CLOSED_NO, also at quorum 0 | RFC D1; MH §1 | F07 |
| 7.2 | Participation below the quorum threshold gives CANCELLED_NO_QUORUM, whatever the YES/NO split | RFC D4; BC §2.2 | F07 |
| 7.3 | After the seal every member of the organisation sees the result: outcome, tallies, thresholds, eligible and voting unit counts | RFC D19; RR (result) | F07 |
| 7.4 | A unit's receipt shows its latest live ballot and is readable by every account with frozen authority for the unit; admin standing or current tenure alone gives no access | RFC D19; RR (receipt, receipt-units) | F07 |
| 7.5 | No screen or route shows another unit's ballot or whether it voted | RFC D19 | F07 |

## Step 8 — Receipt check page (#193 · #267 F08)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 8.1 | The public `/verify` page checks a downloaded receipt against the chain and reports it counted | #193; RR (receipt) | F08 |
| 8.2 | A receipt whose ballot or result does not match the sealed decision on the chain is reported not counted; one naming another chain or contract is reported as unable to verify; its `writer` and `anchored_tx` fields are not compared (the transaction link shows only when `anchored_tx` matches) | #193 | F08 |

## Step 9 — Past motions (#194 · #267 F09)

| ID | Rule | Source | #267 |
| --- | --- | --- | --- |
| 9.1 | A closed or cancelled motion is listed under past motions with its outcome | MH §1 (scopes); #194 | F09 |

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
