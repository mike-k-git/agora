# Evaluation playbook

How we show Agora to the evaluators: what they check, in which order we show it, and how to prove each claimed module works. Draft for the team to comment on; nothing here is decided until the team agrees.

## What the evaluation asks of us

From the subject (v21.2):

- **Every claimed module is demonstrated.** "Only fully functional and properly implemented modules will be counted toward your final score. Non-functional or incomplete modules = 0 points." A module we cannot show working live counts zero, so we claim only what we can show.
- **Pass line: 14 points.** The subject advises aiming higher, "especially if some modules aren't validated during the evaluation".
- **Every member explains the project and their own part,** and how roles, work and communication were organised.
- **A small live change may be asked:** "a minor behaviour change, a few lines of code to write or rewrite, or an easy-to-add feature", done in a few minutes in our usual environment. Each member should know where their code lives and how to rebuild and see a change.
- **Rejection causes (mandatory part):** missing or placeholder Privacy Policy / Terms of Service; any requirement of the general and technical sections not met (list in part 1).

## Part 1: mandatory checks

Run these on the evaluation machine, from a clean clone, before the evaluation day and again on the day.

| # | Requirement (subject) | How the evaluator checks it | How we show it | Status on main |
| --- | --- | --- | --- | --- |
| M1 | Web app with frontend, backend, database | looks at the stack | `make status`: frontend, core-backend, core-db, vms, vms-db containers | done |
| M2 | Git: commits from all members, clear messages | `git shortlog -sn`, `git log` | same commands | to check per member |
| M3 | Runs with a single command in containers | clean clone, one command | `make init-certs`, `make vault-init-prod`, then `make prod` (Appendix C, T-1) | not yet run from a clean clone on the evaluation machine |
| M4 | Latest stable Chrome | uses the site in Chrome | walkthrough below in Chrome | to check on the day's Chrome version |
| M5 | No warnings or errors in the browser console | DevTools console open while clicking | console open during the walkthrough | dashboard clean (#310); a pass over every page in a production build is done on #198's branch, not on main; recheck `/motions` now that Core serves the motion routes (the 501 was seen before they merged) |
| M6 | Privacy Policy + Terms of Service, reachable, real content | footer links | footer → `/privacy`, `/terms` | done (1383 and 643 words) |
| M7 | Multiple users at once, no conflicts or race conditions | two browsers, same building | admin + resident in two windows; two residents voting at once | org/units: yes; concurrent voting: not active yet (Core's ballot routes are not registered) |
| M8 | Clear, responsive, accessible frontend; a CSS solution | resizes the window, phone view | DevTools device toolbar on the walkthrough pages | responsive pass done on #198's branch, not on main |
| M9 | Credentials in a git-ignored `.env`, `.env.example` provided | `git ls-files`, reads `.env.example` | `git check-ignore .env.prod`; secrets come from Vault, Compose files hold none | done |
| M10 | Database with a clear schema and relations | asks for the schema | Prisma schema (`core/backend/prisma/schema.prisma`) + VMS migrations; diagram in the README | diagram missing in README |
| M11 | Sign up + log in, hashed and salted passwords | registers, logs in | register → login; show the hash column in `make psql-core` | done |
| M12 | All forms validated in frontend and backend | submits bad input | empty fields, short password, bad email in register; same request with `curl` gets a 400 | done for the live forms (zod both sides); the table of every form is on #198's branch, not on main |
| M13 | HTTPS for every connection to the backend | tries `http://` | `http://localhost` → 301 to https; other hosts dropped | done |
| M14 | README with the required sections | reads it | README | several sections missing (description, resources + AI use, project management, tech stack and module justifications, schema, features and contributions per member) |

## Part 2: walkthrough by role

One story, about 10–15 minutes, two browser windows (one normal, one private) so two people are signed in at once. Accounts come from the evaluation seed (`docs/OPERATIONS.md`, "Demo data"); every password is `12345678`. This is the short, presenter-led version with each step's status on main; the tour the evaluator drives is Appendix B.

Before: `make init-certs && make vault-init-prod && make prod && make superuser-create && make seed-evaluation` on the evaluation machine (each step and its sign: Appendix C, T-1); a terminal on the server for the superuser.

| Step | Who | What we do | What it proves | Status on main |
| --- | --- | --- | --- | --- |
| 1 | new visitor | register a new account, sign in; show the footer legal pages | sign-up, login, legal pages (M6, M11) | works |
| 2 | that account | request a new building from `/welcome` | organisation create (request) | works |
| 3 | superuser | in the server terminal: `make superuser`, sign in, approve the request | superuser approval; the requester becomes the building's admin | works (terminal only, no screen, by design: `docs/OPERATIONS.md`) |
| 4 | new admin | add units, invite an owner and a tenant, rename the building; revoke one invite | organisation edit, add users; admin-only actions | works |
| 4b | invited owner (private window) | claim the invite on `/join`, see the unit, no admin actions | roles: different views per role (M7) | works |
| 4c | admin | end a membership; delete a unit | remove users from the organisation | works |
| 5 | admin | draft a motion, publish it, it opens | motion lifecycle start | draft, edit and publish work through the app (Core's metadata and publication routes, #312 and earlier); publishing stores the notices and starts no roster or open worker. The voting window must be at least 30 minutes (`core/backend/src/modules/motions/voting-window.ts`): prepare a valid motion in advance and show draft and publish separately; do not shorten the window |
| 6 | owners (two windows) | vote at the same time; one withdraws and votes again | concurrent users, no race | not active yet: Core's ballot routes are not registered |
| 7 | system | motion closes and is sealed; the result is anchored on chain | VMS + blockchain | not active yet through the app; VMS alone: its test suite runs open → cast → seal → anchor |
| 8 | owner | download the receipt, check it on `/verify` and offline with `verifier.py` (full check) or `verifier.sh` (no signature check) | custom module: verifiable receipts | `/verify` page exists; no Core route serves a receipt for download yet |
| 9 | owner | delete own account (with confirmation) | GDPR deletion | merged (#309); rehearse it on the evaluation stack before claiming it (see A9) |
| 10 | operator | Kibana: find the requests we just made; show retention | ELK | merged (#306) |

Seeded accounts cover the steps without waiting: `admin.sonnenhof@agora.test` (admin), `owner1.sonnenhof@agora.test` / `tenant.sonnenhof@agora.test` (residents of the same unit), `nobuilding@agora.test` (its request waits for the superuser, for step 3).

## Part 3: per module

Depth: each module gets a short live proof (1–3 minutes) plus the files to open if the evaluator asks how it works. The proof answers the module's own bullet list in the subject, point by point, because an incomplete module counts zero.

Module list = draft, not agreed by the team. "Pts" counts toward 14. Step-by-step proof for each module (URLs, accounts, commands): Appendix A.

| Module (subject) | Pts | Subject asks | Live proof | Files to open | Status on main | Presenter |
| --- | --- | --- | --- | --- | --- | --- |
| Framework frontend + backend (Major) | 2 | a frontend and a backend framework | any page (Next.js) + an API call (Fastify) | `core/frontend/src/app`, `core/backend/src/app.ts` | done | |
| ORM (Minor) | 1 | an ORM for the database | a Prisma query and its model; SQLAlchemy in VMS | `core/backend/prisma/schema.prisma`, `vms/` models | done | |
| Backend as microservices (Major) | 2 | loosely coupled services, clear interfaces, REST or queues, one responsibility each | Core and VMS: own databases, REST between them, scoped ES256 tokens; call VMS's API | `CONTRACTS.md`, `vms/` | done; live Core → VMS call today is account erasure only | |
| WAF/ModSecurity + Vault (Major) | 2 | strict ModSecurity; secrets in Vault, encrypted and isolated | an injection attempt in a form gets 403; `vault kv get` shows a secret; Compose files hold none | `infra/nginx`, `infra/vault`, README "Vault" | done; free-text false positives under discussion | |
| Organization system (Major) | 2 | create, edit, delete organizations; add and remove users; actions within (create, read, update) | walkthrough steps 2–4c | `core/backend/src/modules/organizations/`, `core/backend/src/modules/organization-requests/` | delete organization: the button and the BFF route exist (#305), only Core's `DELETE /organizations/:id` is missing | |
| ELK (Major) | 2 | Elasticsearch, Logstash, Kibana; retention and archiving; secure access to all components | Kibana login; search the walkthrough's requests; show the retention policy and archive | `infra/elk` | retention + security merged (#306); not yet rehearsed on the evaluation stack | |
| Blockchain, Avalanche (Major) | 2 | Avalanche + Solidity on a test chain; contracts record, manage, retrieve; integrity and immutability | seal anchors a result digest; read it back from the contract; change one byte → verification fails | `contracts/vms`, `vms/` | works through VMS; not through the app (Core's open, seal and receipt routes are not built); our use stores result anchors, not tournament scores → README justification needed | |
| Custom: verifiable vote receipts (Major) | 2 | substantial, complex; README justifies why, challenges, value, why Major | receipt → `verifier.py` offline and `/verify` in the browser; tampered receipt rejected | `vms/verifier.py`, `core/frontend/src/lib/receipt` | depends on the motion flow (Core serves no receipt yet); README justification missing | |
| GDPR (Minor) | 1 | request own data, deletion with confirmation, readable export, confirmation emails | export + deletion from `/settings`, mails in Mailpit (A9) | `core/frontend/src/app/(app)/settings/page.tsx` (+ `core/frontend/src/components/settings/`), `core/backend/src/modules/mail/` | in development: deletion screen (#309) and notice after deletion (#279) are merged; erasure delivery to VMS is off by default (`ERASURE_DELIVERY_ENABLED=false` in `.env.example`), so enable it and observe it before claiming; export still to build (#124) | |

Drafted as not claimed (no working proof on main): advanced permissions (no user CRUD by admin), health/status page with backups (only health endpoints), 2FA, WebSockets, notifications, search, Prometheus/Grafana, additional browsers.

Count: done today = 9 (frameworks 2, ORM 1, microservices 2, WAF + Vault 2, ELK 2: #306 is merged, to rehearse). With Core's organization delete = 11. With the motion flow working through the app, blockchain and custom receipts add 4 = 15, just over the pass line of 14. Without the motion flow, those two can only be shown through VMS directly; whether evaluators accept that is the main risk to the pass line. GDPR adds 1 once the export (#124) is built and the erasure delivery is rehearsed.

## Part 4: the day

The checklist from the freeze to the evaluator sitting down, with fallbacks: Appendix C.

## Appendix A: how to show each module, step by step

For the presenter, when an evaluator asks "show me X". Each card says where to do it, which account to use, what to click or type, and what each step proves. It assumes every module is finished. Each step is tagged:

- **[code]**: written from the code (`main` at `0902898`, or the PR named in the tag).
- **[target]**: written as it should work; the code doesn't do it yet, or we haven't found where it does. **Before the evaluation, go through every [target] step and check it against the code** (`grep -n '\[target' docs/EVALUATION.md`).

Common setup: prod runs on the evaluation machine and the browser is Chrome on that same machine. The app is at `https://localhost`. Kibana and Mailpit listen on `127.0.0.1` only, so they can't be opened from another laptop. Seed accounts all use the password `12345678` (part 2). Other passwords are never written here: each card says how the presenter gets them.

### A1. Frontend + backend frameworks (Major, 2)

The subject asks for a framework for the frontend and one for the backend.

1. Open `https://localhost` and sign in as `admin.sonnenhof@agora.test`. DevTools → Network: the browser calls the frontend's own routes (`/api/estate`, `/api/motions`), not Core: nginx publishes no `/api/core` or `/api/vms` in prod. Then `make logs-core` shows Core's Fastify log lines for the same requests. *Proves: Next.js frontend, Fastify backend behind it.* [code: `infra/nginx/nginx.prod.conf`]
2. If asked how: a page in `core/frontend/src/app/(app)/dashboard/page.tsx`, the route it calls in `core/backend/src/modules/organizations/`, the server setup in `core/backend/src/app.ts`. VMS is a second backend on FastAPI: `vms/app/main.py`. [code]

### A2. ORM (Minor, 1)

The subject asks for an ORM for the database.

1. Open `core/backend/prisma/schema.prisma`, model `Membership`: relations to `User`, `Organization` and `Unit` are declared there, and Prisma generates their queries. Core also uses parameterized raw SQL where Prisma has no equivalent (locks, `FOR UPDATE`, advisory locks: `core/backend/src/modules/auth/user-lifecycle.ts`, `core/backend/src/modules/delivery/outbox.ts`), and migrations sit alongside the schema. [code]
2. Terminal: `make psql-core`, then `\d memberships`. The foreign keys Prisma generated match the schema. *Proves: the schema in the repo is the database.* [code]
3. VMS: SQLAlchemy models and Alembic migrations in `vms/`; `make migrate-check-vms` shows the database matches the models. [code]

### A3. Backend as microservices (Major, 2)

The subject asks for loosely coupled services with clear interfaces (REST or queues), each with one responsibility.

1. Terminal: `make status`. Core and VMS each have their own container and their own database (`core-db`, `vms-db`). [code]
2. The interface: `CONTRACTS.md` and `vms/API.md` (each route, its token, its answers). Core talks to VMS over REST only. [code]
3. Scoped tokens: VMS accepts three ES256 tokens, each for one capability (user token: cast and withdraw; service token: open, seal, read; erasure token: GDPR). A leaked key forges only its own capability. Files: `vms/README.md`, "Three-token ES256 auth". [code]
4. Live: a vote in the app (walkthrough step 6) is a Core → VMS call; `make logs-vms` shows VMS receiving it. [target: needs the motion flow]
5. A call to VMS without a token is refused. Prod nginx publishes no `/api/vms/` on 443 (`infra/nginx/nginx.prod.conf`), so this probe works only against dev (`infra/nginx/nginx.conf:77`); for prod, call VMS from inside the Compose network. [target: write the exact prod command and its code]

### A4. WAF/ModSecurity + Vault (Major, 2)

The subject asks for ModSecurity in a strict configuration, and secrets kept in Vault, encrypted and isolated.

WAF:

1. Terminal, a SQL injection in a request to the login:
   `curl -sk -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' -d '{"email":"a@b.c","password":"x"}' "https://localhost/api/core/auth/login?q=1%27%20OR%20%271%27%3D%271"` → `403`. *Proves: ModSecurity blocks before Core sees it.* [target: prod nginx publishes only some `/api/core/` paths on 443 (`infra/nginx/nginx.prod.conf`), so check this URL answers `403` there; the same probe is in `infra/nginx/waf-smoke.sh`]
2. `make logs-nginx`: the blocked request with its CRS rule id. [code]
3. If asked "strict": `infra/nginx/modsec/main.conf` has `SecRuleEngine On` (blocking, not just logging), and the OWASP CRS is loaded. Any rule we exclude is listed with its reason in `infra/nginx/modsec/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf`. [code]

Vault:

4. `grep -n -i 'password\|secret' docker-compose*.yml .env.prod`: no values, only variable names and Vault paths. *Proves: no secret lives in a file.* [code]
5. Restart and unseal: `make prod` asks for the unseal key, then the operator password, on every start. Until then no service gets a secret. *Proves: secrets encrypted at rest.* [code: README "Secrets delivered by Vault"]
6. Isolation: each service has its own AppRole and reads only its own path. Show one service being refused another's path. [target: name the command for prod; in dev `make test-vault` checks it]
7. Rotation: `make vault-rotate-prod NAME=JWT_SECRET` replaces the value and restarts only the containers that read it; every frontend session ends. [code: README rotation table]

### A5. Organization system (Major, 2)

The subject asks for creating, editing and deleting organizations, adding and removing users, and actions inside an organization.

1. Create: a new account asks for a building on `/welcome`; the superuser approves it in the terminal (`make superuser`, `a <n>`). The requester becomes its admin. [code]
2. Edit: as `admin.harbour@agora.test`, `/organization-settings` → rename the building. [code]
3. Add users: on the same page, invite an owner to unit 1B by email; the invitee claims it on `/join`. [code]
4. Remove users: end a membership; that person no longer sees the building. [code]
5. Actions inside: add a unit, delete a unit, draft and publish a motion. [code for units, and for motion draft and publish; voting is not active]
6. Delete: `/organization-settings` → delete the building, with a confirmation. Its members lose access. [target: the button and the BFF route exist (#305); Core's `DELETE /organizations/:id` is missing]
7. Rights: as `owner.harbour@agora.test`, the settings page shows no admin actions, and calling an admin route returns `403`. [target: name the route for the curl]

### A6. ELK (Major, 2)

The subject asks for Elasticsearch, Logstash and Kibana, with retention and archiving, and secure access to every component.

1. Chrome: `https://localhost:5601`. Log in as `agora_admin` with a wrong password → refused. *Proves: login required.* [code]
2. Log in as `agora_admin`. The password is the one the operator chose at `make vault-init-prod`; if it's lost, `make vault-rotate-prod NAME=KIBANA_ADMIN_PASSWORD` sets a new one. [code]
3. Discover → `agora-logs-*` → filter on the last 15 minutes: the requests of the walkthrough, from every container, in one format. *Proves: Filebeat → Logstash → Elasticsearch works live.* [code]
4. The "Error Logs" saved search: `ERROR` and `FATAL` lines only. [code]
5. Stack Management → Index Lifecycle Policies → `agora-logs`: delete 7 days after the day in the index name. Snapshot and Restore → policy `agora-logs-daily`: a daily snapshot, kept until day 14, the limit in the privacy policy. *Proves: retention and archiving.* [code; menu names: target]
6. The archive from the terminal: the snapshot list command in `infra/elk/README.md` (prod form, run in a one-off `elasticsearch-setup` container). [code]
7. As `agora_admin`, try to delete an index → refused (role reads, never deletes). [code: `tests/access.sh`]
8. Network isolation: the app containers aren't on `agora-elk-network`, and prod publishes no Elasticsearch port. [code]
9. Fallback if Kibana is slow to start: steps 5–7 with `curl` from the one-off container.

### A7. Blockchain on Avalanche (Major, 2)

The subject asks for Avalanche and Solidity on a test chain; contracts that record, manage and retrieve data; integrity and immutability.

Prod anchors on Avalanche's Fuji test chain (dev uses a local Anvil node). [target: prod config for Fuji: `.env.example:105-106` still holds `http://anvil:8545`, chain 31337]

1. After a motion closes (walkthrough step 7), the motion page shows the anchor transaction with a link to the explorer. [target]
2. The explorer: `https://testnet.snowtrace.io/address/<contract address>` → Events. Each motion has two `Committed` events: the roster at open (`RosterCommitment`), the sealed result at the seal (`SealedRoot`). *Proves: recorded on a public test chain.* [code: `infra/anvil/src/Anchors.sol`; explorer link: target]
3. Immutability: `Anchors.sol` refuses a second write for the same motion (`AlreadyAnchored`) and any writer other than the deploying wallet (`Unauthorized`); `make test-contracts` runs both refusals. [code]
4. Retrieve: `python3 vms/verifier.py <receipt.json> --rpc https://api.avax-test.network/ext/bc/C/rpc --contract <address> --chain-id 43113` reads the digest back from the chain and compares it. [code for the flags; Fuji URL and chain id: target]
5. Integrity: change one character in the receipt, run the same command → it fails. [code]
6. If asked "why not tournament scores": the README justifies anchoring vote results instead. [target: README section]

### A8. Custom module: verifiable vote receipts (Major, 2)

The subject asks for a substantial, complex module, and the README must justify it (why, challenges, value, why Major).

1. As `owner1.sonnenhof@agora.test`, after voting, download the receipt from the motion page. [target: no Core route serves a receipt yet]
2. Chrome: `https://localhost/verify`, load the receipt → valid; "How it works" explains the check. This page needs no login. [code: page and `ReceiptCheck`; result wording: target]
3. Offline, without our servers: `python3 vms/verifier.py <receipt.json> --signer <address>` rebuilds the decision digest and checks the signature. `bash vms/verifier.sh "$(cat receipt.json)"` does the offline checks with no Python library; it needs `bash`, `jq`, `xxd` and `sha256sum`. `verifier.sh` does not check the signature (step 5). [code; where the presenter gets the signer address and how the Python dependencies get installed: target]
4. Tamper: change the choice in the receipt → `/verify` and both tools reject it. [code for the tools; target for the page]
5. Honest limit, if asked: `verifier.sh` offline doesn't check the signature, so a receipt rewritten consistently passes it; only the chain read (A7 step 4) rejects it. [code: `vms/README.md`]
6. Privacy: a ballot leaf names no unit (`commitment = hash(unit_id, salt)`), so the public chain doesn't reveal who voted what. [code: `vms/README.md`]

### A9. GDPR (Minor, 1) — in development

Not finished: the export (#124) is still to build. Deletion (#309) and its notice (#279) are merged; delivery of the erasure to VMS is switched off by default (`ERASURE_DELIVERY_ENABLED=false`).

The subject asks that a user can request their data, delete their account with a confirmation, get a readable export, and receive confirmation emails.

Use the second person of the tour (invited at Appendix B step 13, registered at step 14): never a seed account, because deletion can't be undone, and never a building's only admin, because deleting that account leaves the building with no admin.

1. The rights: footer → `/privacy` lists what's stored and points to the export. [code: page; export pointer: target, #124]
2. Export: `/settings` → download my data → a readable JSON file with the account fields, memberships, building history, motions opened, and the unit's ballots labelled as the unit's (not the person's). [target: #124]
3. Confirmation mail for the export: Chrome on the machine → `http://localhost:8025` (Mailpit) → the mail. [code: Mailpit in prod compose; the mail itself: target, #124]
4. Delete: `/settings` → delete account → enter the current password → the account is erased at once and the session ends. A wrong password is refused. [code]
5. The erasure notice arrives in Mailpit after the deletion, never before. [code]
6. Signing in again with that account → refused with "Email or password is incorrect." (the same wording as a wrong password). [code: `core/frontend/src/lib/auth/actions.ts:59`]
7. Terminal: `make psql-core` → the user row has no email or name left. Ballots and the pseudonymous voting history stay, by design (`DATA_RETENTION.md`). VMS is told through the erasure token only when `ERASURE_DELIVERY_ENABLED` is true: enable it for the rehearsal, then watch the delivery and the VMS tombstone before calling this done. [target until rehearsed: column names, the VMS tombstone check; code for the VMS sink]
8. Kibana (A6): search for the deleted address → no hit; log lines carry no addresses. [target]
9. Retention: `DATA_RETENTION.md`; logs kept at most 14 days (A6 step 5). [code]

## Appendix B: the guided tour for the evaluator

The evaluator uses the product themselves, as a new resident, and ends as the admin of their own building. One story of about 20 minutes covers the main paths, the roles, two users at once, and most modules. The short "try to break it" detours steer them to checks we pass. Tags as in Appendix A.

**Cast**
- **Evaluator**: Chrome on the evaluation machine, a normal window. Later a private window for the person they invite.
- **Teammate 1, admin of Sonnenhof 12**: `admin.sonnenhof@agora.test`, on a second laptop or a second Chrome profile.
- **Teammate 2, superuser**: a terminal on the evaluation machine, `make superuser`.

**Before the evaluator sits down** (teammates, about 15 minutes before)
- Stack up and seeded (Appendix C). Mailpit open in a tab at `http://localhost:8025`; every mail the app sends lands there, whatever the address. [code: Mailpit in prod compose; that prod mail goes to it: target]
- Teammate 1 invites the evaluator by email as **owner** of Sonnenhof 12, unit 3B. The address can be anything, for example `evaluator@agora.test`, since Mailpit catches it. [code for the invite; the mail: target, the invite mail isn't sent on main → fallback: copy the code from the admin screen]
- Teammate 1 checks the seeded motions are there: at least one closed with a result, one open. [target: motions aren't seeded yet]

### The story

| # | Who | What they do | What it proves | Tag |
| --- | --- | --- | --- | --- |
| 1 | evaluator | "You've received an invitation." Open Mailpit and read the mail with the code. | invite by email | target |
| 2 | evaluator | Go to `https://localhost`, register with the invited address. *Detour: first try an empty form, a bad email, a short password → each field says why; then register for real.* | sign-up, validation on both sides (M11, M12) | code |
| 3 | evaluator | Sign in. On `/join`, paste the code from the mail (43 characters: copy, don't type). Now an owner of Sonnenhof 12, unit 3B. | invite claim, joining a building | code |
| 4 | evaluator | The dashboard shows the building, the seeded motions, and the closed motion's result. | the resident's view | target (motions) |
| 5 | teammate 1 | While the evaluator watches: draft a new motion and publish it. The voting window is at least 30 minutes (`voting-window.ts`), so draft and publish it in advance for the vote in step 6 and show only the draft and publish here; do not shorten the window. The evaluator's list shows it. | admin creates motions; real-time update or refresh | code (draft, publish), target (the evaluator's list) |
| 6 | evaluator | Open the new motion and vote. Teammate 1 makes owner1 vote at the same time from another window. *Detour: change the vote before it closes; only the last one counts. The voter picks the unit to vote for, and after a reload the panel does not show that unit's earlier vote (no read route for it).* | voting, two users at once (M7) | target (Core's ballot routes are not registered) |
| 7 | evaluator | *Detour: as owner, open `/organization-settings` → no admin actions; the admin route answers 403.* | rights by role | code (page), target (403 shown) |
| 8 | evaluator | "Now open your own building." Settings → "Your own building" → request a new building (name, address); `/welcome` redirects an account that already has a building (`core/frontend/src/app/(app)/settings/page.tsx`). The request waits. | organisation create (request) | code |
| 9 | teammate 2 | On screen, in the terminal: `make superuser`, `l` lists the request, `a <n>` approves it. Say why this is terminal-only (`docs/OPERATIONS.md`). *Optional: `r <n>` rejects the waiting request of `nobuilding@agora.test` with a reason; sign in as that account to show the reason.* | superuser approval | code |
| 10 | evaluator | Reload. The same login now shows two buildings: admin of their own, owner in Sonnenhof 12. Point at the different actions in each. | one person, different roles per building | code (two memberships allowed; motion form asks which building: `useTargetOrg`) |
| 11 | evaluator | Back in Sonnenhof: the motion from step 5 has closed. See the result, download the receipt. | result, receipt | target |
| 12 | evaluator | `https://localhost/verify`: load the receipt → valid. *Detour: change one character in the file, load it again → rejected.* Then, if they want, the offline check and the chain (Appendix A7, A8). | custom module, blockchain | code (page), target (receipt) |
| 13 | evaluator | In their own building, `/organization-settings`: rename it, add units, invite a second person as owner (any address); the mail lands in Mailpit. | organisation edit, add users | code (invite), target (mail) |
| 14 | evaluator | Private window: register the invited person, claim the code on `/join`. | a second user, two sessions at once | code |
| 15 | evaluator | Normal window: draft a motion in their building; the private window votes on it. | actions inside the organisation | target |
| 16 | evaluator | End the second person's membership (the private window loses the building), delete a unit. | remove users | code |
| 17 | evaluator | *Optional:* delete their building, with a confirmation. | organisation delete | target (missing on main) |
| 18 | teammate | Kibana (`https://localhost:5601`, Appendix A6): the evaluator's own requests from the last 20 minutes. | ELK | code |
| 19 | evaluator | *Optional, GDPR in development:* in the private window, the second person's `/settings` → delete the account, and the notice in Mailpit (Appendix A9); with `ERASURE_DELIVERY_ENABLED` on, also the delivery to VMS. Not the evaluator's own account: they are their building's only admin. | GDPR | code (deletion, notice); target (delivery to VMS, until rehearsed) |

**Throughout**
- DevTools console open from step 2: no warnings or errors on any page (M5).
- Once, during steps 10–13: the device toolbar, phone width (M8).
- Footer → `/privacy` and `/terms` once, anywhere (M6).

**If something fails mid-tour:** step 1 mail missing → teammate 1 reads the code from the admin screen. Motion not closing → show the seeded closed motion's receipt. Superuser session expired (15 minutes) → `make superuser` again.

## Appendix C: day-of checklist

Who runs it: one teammate, the **operator**, on the evaluation machine, in the clone the evaluation uses. Tags as in Appendix A. Each line: what to do, then the sign that it worked.

**Two things to know first**
- The clone's folder must be named `agora`: container names follow the folder (`make test-smoke-prod` calls `agora-vault-1`). Only prod runs on this machine; dev in the same folder would reuse the same container names.
- Prod asks for secrets at every start: the Vault **unseal key** and **operator password** (printed once by `make vault-init-prod`), and at the first start the anchor wallet key and the Kibana password (`agora_admin`, 12+ characters). The superuser's password (chosen at `make superuser-create`) has no reset. Keep all five in the team's password manager, never on the machine or in the repo.

### Before the freeze (no fixed day: as early as possible)

These find what is missing, and missing work can't be built in the last day, only dropped.

- [ ] Module list and presenters agreed (part 3). Each presenter has run their card once (Appendix A).
- [ ] Every [target] step of Appendices A and B checked against main: `grep -n '\[target' docs/EVALUATION.md`. Each one becomes [code], gets built, or is cut from the tour.
- [ ] Rootless Docker on the school machine (#304): prod needs ports 80 and 443, which rootless Docker can't open, and Filebeat's mounts need rootful Docker. Until #304 lands, prod can't start there as written, and the T-2 rehearsal can't run. [target: #304; the URL and ports below change with it]

### T-2 days: the frozen version

- [ ] The team picks the tag to show (`git tag eval-<date>` on main). CI green on that commit: both jobs of `smoke.yml` (and `vms.yml` if it ran). Sign: the commit's checks on GitHub are all green.
- [ ] Fuji: the anchor wallet has funds for the day (one transaction per sealed motion), and the contract answers. [target: the balance check command; ask the blockchain owner]
- [ ] Dress rehearsal on the evaluation machine, on an install made with the T-1 steps below: someone outside the team plays the evaluator (Appendix B end to end), console open. Every problem → one bug list; the polishing day fixes what it can, the rest is cut from the tour. T-1 then starts again from a clean install.

### T-1 day: fresh install, as the evaluator would see it

**Machine checks**
- [ ] Tools: `git --version`, `make --version`, `docker compose version` (v2), `jq --version`, `openssl version`, `python3 --version`, `curl --version`. Sign: each prints a version.
- [ ] Chrome is the latest stable: `chrome://settings/help` says "Chrome is up to date". Note the version in the bug list.
- [ ] Ports free: `ss -ltn | grep -E ':(80|443|9443|8025|5601) '` prints nothing.
- [ ] Disk: `df -h "$(docker info -f '{{.DockerRootDir}}')"`: at least 15 GB free (images without cache, Elasticsearch). [target: measure the real need in the rehearsal]
- [ ] Clock: `date` matches a phone's time to the minute (tokens and chain timestamps depend on it).
- [ ] Network: the Fuji RPC answers: `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' <BLOCKCHAIN_RPC_URL of .env.prod>` → `"result":"0xa869"` (43113).

**Clean install** (old prod data goes with the old volumes: see "Reset" below)
- [ ] `git clone <repo URL> agora && cd agora && git checkout eval-<date>`
- [ ] `cp .env.example .env.prod`, then put the Fuji values in it (`BLOCKCHAIN_RPC_URL`, `BLOCKCHAIN_CHAIN_ID=43113`, `ANCHOR_CONTRACT_ADDRESS`, `ANCHOR_DEPLOY_BLOCK`; `vms/README.md`). The wallet key is not written there: Vault asks for it. [target: Fuji values for prod not in `.env.example` (`:105-109` = Anvil); who owns them is open]
- [ ] `make init-certs` → `infra/certs/cert.pem` and `key.pem` exist. [code: `make prod` checks the certificate but doesn't make one]
- [ ] `make vault-init-prod`: copy the unseal key and operator password it prints into the password manager **before** answering its prompt; paste the wallet key and Kibana password when asked. Sign: "Prod Vault is initialized".
- [ ] `make prod`: give the unseal key, then the operator password. Sign: "Prod environment running!", then `docker ps --format '{{.Names}} {{.Status}}'` shows every `agora-*` service up, healthy where it has a check.
- [ ] `make superuser-create`: an email and password the team chooses; into the password manager.
- [ ] `make seed-evaluation`, answer `yes`. Sign: it signs every seeded account in and ends without an error.
- [ ] `make test-smoke-prod`. Sign: "All prod smoke tests passed!" (12 steps). Note: `make health` checks the dev address (`:8443`) and says UNREACHABLE in prod; it isn't a prod check.
- [ ] ELK: open `https://localhost:5601`, log in as `agora_admin`; the requests of the smoke test are there. [code; `make test-elk-access` is dev-only, so this is the prod check]
- [ ] Full tour (Appendix B) once, console open on every page, with an evaluator address used only for this run (see "Mail limit"). Then the console pass: every page of the app once, no red or yellow line. Each finding → bug list.
- [ ] Phone width: DevTools device toolbar on the tour's pages (M8).

**Reset after the rehearsal** [target: there's no prod reset target. Deleting the data volumes below empties Core, VMS and the logs but keeps Vault, so no new keys are needed. Who adds the target, and whether to delete by hand meanwhile, is open]
- [ ] `docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod down` (removes the containers, keeps the volumes; `make stop` only stops them, and a stopped container still holds its volume), then `docker volume rm agora_core-db-prod-data agora_vms-db-prod-data agora_es-prod-data` (and `agora_es-prod-snapshots`), then `make prod`, `make superuser-create`, `make seed-evaluation`. Results already anchored on Fuji stay there; that's expected, the contract is never redeployed.

### Morning of the evaluation

- [ ] Machine started; `make prod` (unseal key + operator password). Sign as at T-1.
- [ ] `git describe --tags` prints the frozen tag; `git status --short` prints nothing.
- [ ] Seed state matches the tour: the evaluator's unit (Sonnenhof 12, 3B) is free, seeded motions are there (one closed with a result, one open). [target: motions aren't seeded yet]
- [ ] Accounts sheet printed: the seed accounts (`docs/OPERATIONS.md`, "Demo data"; password `12345678`), the evaluator's address for the day, the second person's address. No other password on paper.
- [ ] Each presenter: the files of their part open in their editor, and they know the rebuild command for a small change (`make prod` rebuilds; a change to one service: `docker compose ... up -d --build <service>`). [target: write the one-service command per service]

### T-30 minutes

- [ ] `make test-smoke-prod` → all pass. **At least one minute before the evaluator registers:** its last step uses up this machine's login and register limit for a minute.
- [ ] Chrome: open `https://localhost` once and accept the certificate warning (the certificate is self-signed), so the evaluator doesn't start on a warning page. Same for `https://localhost:5601`.
- [ ] Tabs ready: the app (signed out), Mailpit `http://localhost:8025` (emptied: "Delete all"), Kibana (signed in), DevTools console open and cleared.
- [ ] Teammate 1 signed in as `admin.sonnenhof@agora.test` on the second laptop or Chrome profile; sends the evaluator's invite (Appendix B, "Before").
- [ ] Teammate 2: a terminal in `agora/`, ready to run `make superuser` (its session lasts 15 minutes, so start it at step 9, not before).

### Fallbacks

| Problem | What we do |
| --- | --- |
| Fuji RPC or network down | Seal and anchoring can't finish; show the anchored results from the rehearsal on the explorer, the receipt check offline (`verifier.py`), and say why. [target: a second RPC URL as backup] |
| Invite mail missing | Teammate 1 reads the code from the admin screen. |
| Mail limit | Core sends at most 3 mails per address in 15 minutes (`MAIL_ADDRESS_LIMIT`, `.env.example:101`): use a fresh address for each run, never the rehearsal's. |
| A service down mid-tour | `docker ps` → `docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod up -d <service>`; a Vault restart needs `make vault-unseal-prod`. |
| Machine restarted | `make prod` again (unseal key + operator password); data stays. |
| `make vault-init-prod` stopped halfway | It refuses to run on an initialized Vault. On a fresh install only: delete `agora_vault-prod-data` and run it again. Never once real data exists. |
| Login or register answers "too many attempts" | The smoke test's rate limit: wait one minute. |
