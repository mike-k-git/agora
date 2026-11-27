# Flow tests (end to end)

One catalogue of rules, `tests/CASES.md`, three levels of test. A step's flow tests are part of its definition of done: the PR that builds a step adds the cases and the tests for it.

| Level | Where | What it drives |
| --- | --- | --- |
| A | `core/backend/tests/api` | Core inside its own process |
| B | `tests/e2e/steps`, `flow.test.mjs` | Core's API through nginx on a throwaway stack |
| C | `core/frontend/e2e` | The real pages in Chromium, on the same stack |

## Run

Stop the dev stack first (ports and container names are shared), then:

```sh
sh tests/e2e/stack.sh up        # throwaway stack, about 10 minutes
make test-e2e                   # levels A, B and C, writes tests/e2e/report.md
make test-e2e-browser           # level C only
make e2e-down
```

The stack runs the committed state of the branch: commit before `stack.sh up`.

**Do not rerun level C right after a run.** Level C throttles its own Server Action calls to stay under nginx's per-IP rate limit, and a run spends that budget. A second run started at once can wait on the throttle for longer than the 20 s expect timeout, and then cases 1.8 (Sign out) and 1.9 (Save profile) fail with "Server Actions still held by the test throttle" or a 60 s timeout, with nothing wrong in the app (measured 24/11: 1.8 failed in 2 of 8 back-to-back runs, in none of 4 runs on a fresh stack). The voting cases (steps 6–9) are hit too: their votes must land inside a 60-second window, and throttle waits can use it up (27/11: 6.6 found the motion no longer open in a run started right after another, and passed after a one-minute pause). Wait about a minute, or run `make e2e-down` and `stack.sh up` for a fresh budget, and rerun before you suspect a bug.

## Add a case

1. Add the rule to `tests/CASES.md` at the end of its step (new ID, never renumbered).
2. Level C: add `caseTest("<id>", "<title>", <given>, async ({ page, world }) => { … })` to the step's file in `core/frontend/e2e`. The test name gets the `-C` suffix the report reads. `given` lists what exists before the test (users, organisations, units, invites, memberships); the fixtures write it into Core's database, so the test starts from that and nothing else.
   Motions too (`tests/e2e/fixtures/fixture.ts`): `DRAFT` and `PUBLISHED` are made through Core's motion services; `OPENING` inserts a published motion whose 30-minute window ends `closesInSeconds` later (default 60), so Core's voting routine opens it within seconds and closes, seals and verifies it on Anvil once the window ends, as `make seed` does. Cases that share such a motion while Core moves it on (steps 6–9) run in one file in serial mode, and every test after the first passes `SAME_WORLD` instead of a spec, so it starts from the records the test before it left (`core/frontend/e2e/step6-9-voting.spec.ts`).
3. A rule with no screen (for example, only the superuser can review a request) is `notInScope(id, title, why)` at level C and is checked at level B.
4. Sign in with `signIn`. Look elements up by role or label inside the `form` or dialog they belong to: Next's route announcer is also `role="alert"`.
5. Server Action calls are throttled for you (nginx limits them per client IP). Do not add sleeps, and do not call actions outside `caseTest`.

## Prove the test can fail (one control per claim)

A test that passes proves nothing until a broken claim turns it red. For each claim your case makes: change one input in the spec file itself so the claim becomes false (for example the valid password, a second unit with a different number, the admin instead of the resident), run

```sh
cd core/frontend && npx playwright test e2e/<file>.spec.ts -g "<id>-C"
```

(with the variables `tests/e2e/run.sh` sets), and check that it fails on that claim's own assertion, not on setup or a rate limit. Undo the change with `git restore core/frontend/e2e/<file>.spec.ts`; never keep a control copy under `e2e/`, because Playwright runs every spec file there in each full run. Say in the PR which controls you ran, with the assertion each one turned red.
