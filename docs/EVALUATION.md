# Evaluation playbook

How we present Agora to the evaluators. It is one guided tour of the product, in which every module we claim shows up in the place where it does its job. Each claimed module also has a card with the files to open when an evaluator asks how it works. The checks the subject makes mandatory come after the cards, then the checklist for the day.

Draft for the team. The module list is a proposal, and nothing in this file is decided until the team agrees.

**How it was written.** It was read from the code on `main` at `ea45dac` (26/11) and brought up to `67cef9d` (29/11). The only run behind it is the console check of M5. Every step is tagged:

- **[code]**: the code on `main` does this.
- **[target: …]**: not on `main` yet, or not seen working yet. The tag says what is missing. Before the evaluation, each one is either built and rehearsed, or cut from the tour (`grep -n '\[target' docs/EVALUATION.md`).

## What the evaluation asks of us

From the subject (v21.2):

- **Every claimed module is shown working.** "Only fully functional and properly implemented modules will be counted toward your final score. Non-functional or incomplete modules = 0 points." So we claim only what we can show live, and each demonstration answers every bullet of its module.
- **14 points pass.** Each point above 14 is a bonus, up to 5, so 19 is the maximum.
- **Every member explains the project and their own part,** and how roles, work and communication were organised. The roles are in the README's team section (#317).
- **A small live change may be asked**: a few lines in our usual environment. Every member knows where their code lives and how to rebuild it (Part 5, "Morning").
- **The mandatory part can reject the project**: missing or placeholder legal pages, or any requirement of the general and technical sections not met (Part 4).

## Part 1: the modules we claim

The proposed list comes to 20 points against a cap of 19, which leaves one spare point. A module stays on the list only if it passes a rehearsal on the frozen evaluation tag, with a named presenter and evidence we saw (uschi909's rule, 3/11).

| Module (subject) | Pts | Shown in the tour | Ready on `main`? | Presenter |
| --- | --- | --- | --- | --- |
| Frameworks, frontend + backend (Major) | 2 | Act 6 | yes | |
| ORM (Minor) | 1 | Act 6 | yes | |
| Backend as microservices (Major) | 2 | Acts 4, 6 | yes. Core calls VMS since voting is on in `make evaluate` (#398) | Mikhail |
| WAF/ModSecurity + Vault (Major) | 2 | Acts 2, 6 | yes (plain names and addresses pass PL2 since #377) | Mikhail |
| ELK (Major) | 2 | Act 6 | yes, not yet rehearsed on the evaluation stack | |
| Multiple languages, 3 (Minor) | 1 | Act 1, then everywhere | yes (en, de, ru) | |
| Server-side rendering (Minor) | 1 | Act 1 | yes | |
| Custom-made design system (Minor) | 1 | Act 1 | yes. The primitives started from the shadcn registry and are restyled with our tokens; the app's own components sit on top, and Lucide supplies the icons (`core/frontend/docs/DESIGN-SYSTEM.md`) | |
| Additional browsers (Minor) | 1 | Act 7 | yes: Firefox and Brave by automated runs, Safari 26.5 by hand on macOS (`core/frontend/docs/BROWSERS.md`). Brave shares Chrome's engine; Edge is not checked | |
| Organization system (Major) | 2 | Acts 2, 3 | yes | |
| Blockchain, Avalanche (Major) | 2 | Act 4 | yes: voting is on in `make evaluate` (#398), not yet rehearsed on the evaluation stack | Mikhail |
| Custom Major: verifiable vote receipts | 2 | Act 4 | not yet: runs like blockchain; the README justification is in #317 (draft) | Mikhail |
| GDPR (Minor) | 1 | Act 5 | yes: export, deletion with the password, and both confirmation mails are Core's. VMS keeps the pseudonymous ballots (Act 5.4); erasure delivery to VMS stays off on the evaluation stack (`docs/RUNBOOK.md` 2.4) | |

**Arithmetic.** The twelve rows marked "yes" make 18 points: the pass line, with four points of margin. Receipts (+2) depend on #317 merging. If it holds, we claim 20 and the cap counts 19.

**Not claimed** (not complete on `main`): advanced permissions (no user CRUD for admins, #200), notification system (Core sends a notice only when a motion is published; the subject asks for every create, update and delete), status page and backups (#196), 2FA (#199), WebSockets (#201), advanced search (#202).

## Part 2: before the tour

- **The stack**: prod, started from a clean clone with the frozen tag (Part 5). The school computer runs a rootless Docker, so the stack publishes the app on port 8443 and its HTTP redirect on 8081 (`docs/RUNBOOK.md`, `NGINX_HTTPS_PORT=8443`, `NGINX_HTTP_PORT=8081`): the app is at `https://localhost:8443`, and every address in this playbook carries that port. On a machine that leaves both variables unset, drop `:8443` and use `http://localhost` for the redirect. Kibana is at `https://localhost:5601` and Mailpit at `http://localhost:8025`, both reachable from this machine only. Mailpit answers over plain HTTP on purpose: it is the test viewer for the mails Core sends, not part of the site, and `docker-compose.prod.yml` binds it to `127.0.0.1`, so no request to it leaves the machine. The site and its backend are HTTPS only (M13).
- **Accounts**: the evaluation seed (`docs/OPERATIONS.md`, "Demo data"). The password of every seed account is `12345678`.
- **The cast**:
  - The **evaluator** uses Chrome on the evaluation machine, in a normal window, plus a private window later for a second person.
  - **Teammate 1** is the admin of Sonnenhof 12 (`admin.sonnenhof@agora.test`), on a second Chrome profile.
  - **Teammate 2**, whoever is on site at the evaluation machine, is the superuser, in a terminal on that machine (`make superuser`), and shares its screen with anyone joining by video.
- **Prepared before the evaluator sits down** [target: rehearse on the evaluation stack]:
  - **Motion A**, closed and sealed, with votes from `owner1` and `owner2`. It gives the tour a result and a receipt to open at any time. The reset after the rehearsal deletes it, so teammate 1 creates it after the last reset, at least 35 minutes before the evaluator sits down: the window lasts at least 30 minutes (`core/backend/src/modules/motions/voting-window.ts`) and is never shortened for the demo, and the seal follows the close.
  - **Motion B**, saved as a draft only. Teammate 1 publishes it during the tour, right after Act 2.3, with its opening a few minutes ahead and its window covering Act 4. Core fixes the voters when a motion opens, and unit 3B has an owner only once the evaluator claims it.
  - Both motions use **Owner vote**. The form starts with Tenant vote, and unit 1A has a tenant, so a tenant vote would refuse the ballot of `owner1` (`core/backend/src/modules/motions/eligibility.ts`).
  - `make seed-evaluation` leaves Sonnenhof's Owner vote draft "Replace the entrance door", which serves as Motion B: teammate 1 sets its window before publishing it. Closed motions are seeded in dev only (`docs/OPERATIONS.md`, "Demo data"), so teammate 1 creates Motion A through the app.
- **Open on the screen**: the DevTools console, kept open for the whole tour (no warnings or errors: M5). One 403 is expected after the deletion of Act 3.8, and the presenter names it before it shows.

## Part 3: the tour

One story of about 30 minutes. The evaluator plays a new resident of Sonnenhof 12 and ends as the admin of a building. Each act ends with what it proved. Short detours marked *Try* invite the evaluator to break something we refuse.

### Act 1: the public site (≈3 min)

1. Open `https://localhost:8443`. The landing page is in the browser's language. [code]
2. Switch the language in the header: English, German, Russian. Every label changes, and so do the legal pages. [code: `core/frontend/src/components/layout/language-switcher.tsx`]
3. Footer → Privacy Policy and Terms of Service: real text in each language. [code]
4. *Try*: View page source (Ctrl+U) on the landing page or `/login`. The text is in the HTML the server sent. Then DevTools → Disable JavaScript → reload: the page still reads. `curl -k https://localhost:8443/robots.txt` and `/sitemap.xml` answer. With `curl -k -H 'Accept-Language: de' https://localhost:8443/login | grep og:`, the preview metadata is German. [code: `core/frontend/docs/SSR.md`, "How to show it", written for dev's `:8443`]
5. Open `https://localhost:8443/components`: the design system, live in production. It holds the colour tokens in both themes with their contrast, the four faces, the icons and every primitive in each state. Switch it to dark. [code: #406]

**Proves:** languages (switcher, three full translations), SSR, design system, legal pages (M6).

### Act 2: joining a building (≈5 min)

1. Teammate 1, as Sonnenhof's admin, opens unit 3B and invites the evaluator's address, for example `evaluator@agora.test`. Core sends no invitation mail: the page shows the invitation link, and teammate 1 hands it over. [code: `resident-seat.tsx`; the mail templates exist, but only `send-sample-mails.ts` uses them]
2. The evaluator opens `/register`. *Try*: an empty form, a bad email, a short password. Each field says what is wrong. Core checks the same rules again on its side (`core/frontend/docs/FORM-VALIDATION.md`). Then register for real. [code: zod in the frontend and in Core]
3. Open the invitation link (`/join#invite=…`) and claim it. The evaluator is now an owner of 3B. Teammate 1 now publishes motion B (Part 2), so 3B is among its voters. [code]
4. *Try* (WAF): run `curl -sk -o /dev/null -w '%{http_code}\n' "https://localhost:8443/login?q=1%27%20OR%20%271%27%3D%271"` → `403`. ModSecurity refuses it before the app sees it. Typing the same text into the forms of this act shows no 403: the browser checks the email field first, and the WAF does not inspect password fields, which hold any text by design (`infra/nginx/modsec/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf`). [target: run this exact probe on prod at the rehearsal; `make test-smoke-prod` runs the WAF's probes against prod]

**Proves:** sign-up with hashed passwords (M11), validation in both places (M12), WAF, organization system ("add users").

### Act 3: the building and its roles (≈7 min)

1. As an owner, the evaluator sees the building, the unit and the motions, but no admin actions. *Try*: open `/organization-settings` and see that it offers nothing to change. [code for the page; target: the route to `curl` for the 403]
2. Two windows at once: teammate 1 renames the building, and the evaluator's window shows the new name after a reload. [code]
3. Teammate 1 adds a unit, ends a membership and deletes a unit with nobody in it. A unit that someone holds or was invited to is refused, with the reason. [code]
4. Building creation: in Settings → "Your own building", the evaluator requests a building (name and address). [code: `request-organization-form.tsx`]
5. Teammate 2, in the terminal: `make superuser`, `l` lists the waiting requests, `a <n>` approves the evaluator's. Explain why approval happens only in the terminal, by design (`docs/OPERATIONS.md`). *Try*: `r <n>` rejects the request of `nobuilding@agora.test` with a reason; signing in as that account shows the reason. [code]
6. The evaluator reloads. One login now has two buildings: admin of their own, owner in Sonnenhof. The actions differ between the two. [code]
7. In their own building: add units and invite a second person. In the private window, register that person and claim the link. Two sessions are live at once. [code]
8. Deletion: an empty building can be deleted (one that never had a resident, with no proposals, clauses or motions past draft). The evaluator's building now has a resident, so "Delete" explains why it is kept. To show a deletion, the evaluator creates a second building through the same request and approval, then deletes it right away, with the typed confirmation. Say before it shows: the console then logs one 403, because the settings page asks for the building list once more before it leaves (open, `core/frontend/docs/BROWSERS.md`). [code: #389, #403; the rule is in `organization-danger-zone.tsx`]

**Proves:** organization system (create, edit, delete; add and remove users; actions inside), roles with different views, several users at once (M7).

### Act 4: a vote, from ballot to blockchain (≈8 min) [target: rehearse all of it on the evaluation stack; voting is on in `make evaluate` since #398]

> **Evaluation scope (#415).** Admin cancellation is unavailable. The live admin UI hides Cancel motion. Demonstrate the scheduled close and resulting tally.

1. Motion B is open. The evaluator votes, and owner1 votes at the same moment from teammate 1's window. *Try*: change the vote before the close; only the last one counts. [target: rehearse]
2. The Notifications bell showed motion B when it was published. [code: `MOTION_PUBLISHED`, the one notice Core sends]
3. Motion A, closed and sealed: the result, and the receipt download for a unit that voted (sign in as `owner1.sonnenhof@agora.test`). [target: rehearse; code for the routes `GET /motions/:id/result`, `/receipt-units`, `/receipt/:unitId` and the components `sealed-result.tsx`, `receipt-panel.tsx`]
4. `https://localhost:8443/verify`, no login needed: load the receipt → valid. *Try*: in a copy of the file, change `receipt.choice` (`"yes"` → `"no"`, or the reverse) and load the copy → rejected: the changed choice no longer matches the ballot in the sealed tree. [code for the page; target: an evaluation receipt]
5. Verify against Fuji without Agora's servers. The file from the motion page holds the receipt inside an envelope, and both scripts read only the receipt. Save the download as `receipt-download.json`, then take the receipt out: `jq -e .receipt receipt-download.json > r.json` (with `-e`, `jq` exits non-zero when the file holds no receipt). If it exits non-zero, stop here and run neither verifier. `bash vms/verifier.sh "$(cat r.json)" https://api.avax-test.network/ext/bc/C/rpc 0x44B93c194EEa884bf963f19298f5E7F939DCc1B9 43113` rebuilds the sealed root and the digest, and it compares the digest with the anchor on Fuji. It needs `bash`, `jq`, `xxd`, `sha256sum` and `curl`. It does not check the signature, and we say so. `python3 vms/verifier.py r.json --rpc https://api.avax-test.network/ext/bc/C/rpc --contract 0x44B93c194EEa884bf963f19298f5E7F939DCc1B9 --chain-id 43113` also recovers the signer and compares it with `writer()` of the contract. It needs Python 3.14 and `eth_account` on the host. Both scripts read the chain through Fuji's public RPC, the `https://api.avax-test.network/…` address in each command. [target: run both on an evaluation receipt]
6. The chain itself: `https://testnet.snowtrace.io/address/0x44B93c194EEa884bf963f19298f5E7F939DCc1B9` → Events. Each motion has two `Committed` events, the roster at open and, at seal, the signed decision digest, which includes the ballot root. [target]
7. Behind it: `docker logs -f agora-vms-1` shows VMS receiving the ballots and the seal from Core, each call signed with a scoped ES256 token. [target: rehearse]

**Proves:** blockchain (record, retrieve, immutability), the custom receipts module, microservices talking over REST, and concurrent votes with no race (M7).

### Act 5: your data (≈4 min)

1. In the private window, the second person opens Settings → export my data. A readable JSON file downloads (`agora-account-export.json`), and a confirmation mail arrives in Mailpit. [code: `export-data-button.tsx`, `core/backend/src/modules/auth/account-export.ts`]
2. Still in Settings: delete the account, typing the current password. A wrong password is refused. Once the deletion goes through, the session ends and the erasure notice arrives in Mailpit. [code: #309, #279]
3. Sign in again with that account → "Email or password is incorrect.", the same answer as for a wrong password. [code]
4. What stays after a deletion, and why: the unit's ballots and the pseudonymous voting history (`DATA_RETENTION.md`). [code]

We use the second person, never a seed account and never the evaluator, who is the only admin of their building. No hand-over of the admin role exists: a building whose last admin leaves keeps working for its members, but nobody can open motions or change its units and residents. A known gap, not claimed by any module.

**Proves:** GDPR (request and export, deletion with confirmation, confirmation mails).

### Act 6: under the hood (≈6 min, a teammate at the terminal)

The `make` helpers for logs, status and the databases read `.env.dev`, which the evaluation clone does not have, so this act uses Docker (`docs/RUNBOOK.md` "Logs and status").

1. `docker ps --format 'table {{.Names}}\t{{.Status}}'`: separate containers for the frontend, Core with its database, VMS with its own database, and the ELK, Vault and Mailpit services. [code]
2. Frameworks: Next.js pages call the frontend's own `/api/...` routes (DevTools → Network). `docker logs --tail 50 agora-core-backend-1` shows Fastify serving the same requests. VMS is FastAPI. [code]
3. ORM: `core/backend/prisma/schema.prisma` declares the relations, and `\d memberships` in `docker exec -it agora-core-db-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'` shows the matching foreign keys. VMS uses SQLAlchemy with Alembic (`vms/alembic/versions/`). [code]
4. Microservices: `CONTRACTS.md` and `vms/API.md` define the interface. Each service has its own database and one responsibility, and VMS accepts three ES256 tokens, each scoped to one capability. [code]
5. Vault: `grep -n -i 'password\|secret' docker-compose*.yml` finds names and Vault paths only, never a value. `make evaluate` asks for the unseal key at every start (`docs/RUNBOOK.md` Part 3). [code: README "Secrets delivered by Vault"]
6. Kibana, at `https://localhost:5601`: log in as `agora_admin` (a wrong password is refused first). In Discover, `agora-logs-*` holds the tour's own requests from every container. The "WAF blocks" search shows the 403 of Act 2 with its rule ids. As `agora_admin`, deleting an index is refused. Then show retention in the files, because `agora_admin` reads the logs only and holds no cluster privilege to open the policies in Kibana: `infra/elk/elasticsearch/policies/ilm-agora-logs.json` (lifecycle policy `agora-logs`) deletes after 7 days, and `slm-agora-logs.json` (snapshot policy `agora-logs-daily`) archives daily, kept up to day 14. [code: `infra/elk/README.md`, roles in `infra/elk/elasticsearch/setup.sh`; the menu names are a target until the rehearsal]

**Proves:** frameworks, ORM, microservices, Vault, ELK, and the link between the WAF and ELK.

### Act 7: another browser (≈2 min)

Open the same pages in Firefox (and Brave, or Safari on a Mac): the landing page, sign in, a motion, `/verify`. Then show `core/frontend/docs/BROWSERS.md`, with the versions, the result, and the known differences such as date pickers and Safari's date wording. [code: #367, #407; Firefox and Brave runs were automated with Playwright, Safari was run by hand]

**Proves:** additional browsers.

**If something fails mid-tour:**

| Problem | Fallback |
| --- | --- |
| Motion B stuck | Use motion A instead: load its receipt on `/verify`, run the Act 4.5 checks on it, and show its anchors on Snowtrace |
| Fuji down | `/verify` and both Act 4.5 commands read Fuji, so they fail too. Run only the signature check, which reads no chain: `python3 vms/verifier.py r.json --signer 0xd5b953d7b4Dc5EEf1085C087D1Ca5A0282A57626` (the contract's writer). Say that the anchor check waits for Fuji |
| Superuser session expired (15 min) | `make superuser` again |
| "Too many attempts" at login | The smoke test's rate limit; wait one minute |
| A service down | `docker ps`, then `docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod up -d <service>` |

## Part 4: module cards and mandatory checks

### Module cards

For the moment an evaluator says "show me how X works". Each card lists the subject's bullets, where the tour answered them, and the files to open.

| Module | Subject bullets → where shown | Files to open |
| --- | --- | --- |
| Frameworks | frontend + backend framework → Act 6.2 | `core/frontend/src/app/`, `core/backend/src/app.ts`, `vms/app/main.py` |
| ORM | an ORM → Act 6.3. Core also writes parameterized SQL for locks (`user-lifecycle.ts`, `outbox.ts`); Prisma holds the schema and migrations | `core/backend/prisma/schema.prisma`, `vms/` models + Alembic |
| Microservices | loosely coupled, clear interfaces, REST, one responsibility → Acts 4.7, 6.4 | `CONTRACTS.md`, `vms/API.md`, `vms/README.md` "Three-token ES256 auth" |
| WAF + Vault | strict ModSecurity → Act 2.4 (CRS at paranoia level 2, `SecRuleEngine On`); secrets in Vault, encrypted and isolated → Act 6.5 (one AppRole per service; rotation with `make vault-rotate-prod NAME=…`) | `infra/nginx/modsec/main.conf`, the exclusion files, `infra/vault/`, README "Vault" |
| ELK | store, collect, visualize → Act 6.6; retention and archiving → ILM + SLM; secure access → login, roles, ELK on its own network, no Elasticsearch port in prod | `infra/elk/`, `infra/elk/README.md` |
| Languages | i18n system, 3 complete languages, switcher, every text translatable → Act 1.2 | `core/frontend/src/lib/i18n/` (en, de, ru) |
| SSR | performance and SEO → Act 1.4 | `core/frontend/docs/SSR.md` |
| Design system | palette, typography, icons, ≥ 10 reusable components → Act 1.5 | `core/frontend/docs/DESIGN-SYSTEM.md`, `/components`, `design/` (FigCraft file + PDFs), the token test |
| Browsers | 2 more browsers, tested and fixed, limitations documented, consistent UI → Act 7 | `core/frontend/docs/BROWSERS.md`, `MANUAL-BROWSER-TEST.md` |
| Organization system | create, edit, delete; add and remove users; actions inside → Acts 2–3 | `core/backend/src/modules/organizations/`, `organization-requests/`, `invitations/` |
| Blockchain | Avalanche + Solidity on a test chain; record, manage, retrieve; integrity → Act 4.5–4.6. `Anchors.sol` refuses a second write (`AlreadyAnchored`) and any other writer (`Unauthorized`), and the contract tests run both: `docker build -q -f infra/anvil/Dockerfile.test -t agora-anvil-test infra/anvil && docker run --rm agora-anvil-test -vv`. We anchor vote results, not tournament scores: README justification | `contracts/vms/`, `infra/anvil/src/Anchors.sol`, `vms/` |
| Verifiable receipts | substantial, README justifies it → Act 4.3–4.5. A ballot leaf names no unit (`commitment = hash(unit_id, salt)`), so the public chain shows no one's vote | `vms/verifier.py`, `vms/verifier.sh`, `core/frontend/src/components/receipt/` |
| GDPR | request data, deletion with confirmation, readable export, confirmation mails → Act 5 | `core/backend/src/modules/auth/account-export.ts`, `account-erasure-notice.ts`, `DATA_RETENTION.md` |

### Mandatory checks

| # | Requirement | Where it is shown | State on `main` |
| --- | --- | --- | --- |
| M1 | Frontend, backend, database | Act 6.1 | done |
| M2 | Commits from every member, clear messages | `git shortlog -sn` | to check per member (meeting 24/11: the history moves to the school repo) |
| M3 | Runs in containers with one command | Part 5, T-1 | `make evaluate` on a new clone, after the `.env.prod` of `docs/RUNBOOK.md` 2.2: it creates the certificate, initializes Vault and starts the stack, voting on Fuji included (RUNBOOK 2.6, run on a school PC 27/11) |
| M4 | Latest stable Chrome | the whole tour | check the version on the day |
| M5 | No console warnings or errors | console open throughout | 0 warnings and errors on a fresh prod stack (`make evaluate` + `seed-evaluation` at `67cef9d`, headless Chrome 149, every page signed out and as each Sonnenhof seed role, 29/11). Still to check: windowed Chrome on the school computer (meeting 24/11) |
| M6 | Privacy Policy + Terms, real content | Act 1.3 | done, in three languages |
| M7 | Several users at once, no conflicts | Acts 3.2, 3.7, 4.1 | done for organisations; concurrent votes: Act 4.1 [target: rehearse] |
| M8 | Clear, responsive, accessible; a CSS solution | DevTools device toolbar once, at phone width | Tailwind; layout audited at 1280/768/360 px (BROWSERS.md) |
| M9 | Credentials in git-ignored `.env`, `.env.example` given | `git check-ignore .env.prod`; Vault | done |
| M10 | Clear database schema with relations | `schema.prisma` + VMS migrations | diagram in the README: #317 |
| M11 | Sign-up and login, hashed and salted passwords | Act 2.2; the hash column in Core's database (Act 6.3) | done |
| M12 | Every form validated in frontend and backend | Act 2.2 | done (`core/frontend/docs/FORM-VALIDATION.md`) |
| M13 | HTTPS everywhere | `curl -sI http://localhost:8081` → redirect to `https://localhost:8443` | done |
| M14 | README with the required sections | README | #317 (draft) |

## Part 5: the day

The **operator** is one teammate on the evaluation machine, in the clone the evaluation uses. Each line says what to do, then the sign that it worked.

**Secrets to keep in the team's password manager, never on the machine or in the repo**: the Vault unseal key and operator password (printed once by `make evaluate` at the first start), the anchor wallet key, the Kibana password and the SMTP password (each asked once, while Vault has none yet: `infra/vault/operator.sh`), and the superuser password (chosen at `make superuser-create`, with no reset).

### Before the freeze

- [ ] The module list and the presenters are agreed (Part 1), and each presenter has run their card once.
- [ ] Every `[target]` is resolved: built and rehearsed, or cut.
- [x] #398 has landed: `make evaluate` starts voting on the evaluation contract (`docs/RUNBOOK.md` 2.4: `coreVoting` is `"true"`).

### T-2 days: the frozen version

- [ ] Tag the commit to show (`git tag eval-<date>` on `main`) once CI is green on it (`smoke`, `smoke-prod`, and `vms` if it ran).
- [ ] GDPR: run Act 5 once on the frozen stack: the export downloads, a wrong password is refused, the deletion ends the session, both mails arrive in Mailpit, and the deleted account's sign-in is refused.
- [ ] The Fuji wallet has funds for the day (one transaction per open and per seal). [target: the balance command]
- [ ] Dress rehearsal: someone outside the team plays the evaluator through the whole of Part 3, console open. Every problem goes on one bug list. Fix what can be fixed; cut the rest from the tour.

### T-1: fresh install, as the evaluator would see it

- [ ] The school PC: `docs/RUNBOOK.md` Part 1, steps 1.1 to 1.6 (tools, a clean Docker daemon, the data root, the old clone, the ports and the clock).
- [ ] Clone and install: `docs/RUNBOOK.md` Part 2, steps 2.1 to 2.6 (clone, `.env.prod`, certificate, render, wallet balance, `make evaluate`), with `git checkout eval-<date>` after the clone. Store the unseal key and the operator password that `make evaluate` prints **before** answering its first prompt. Sign: "Prod environment running!".
- [ ] `make superuser-create`, then `make seed-evaluation` (answer `yes`). Sign: every seeded account signs in and the command ends without an error.
- [ ] `make test-smoke-prod`. Sign: every one of its 14 steps passes. `make health` checks dev only, so it is not a prod check.
- [ ] Kibana: log in as `agora_admin`; the smoke test's requests are in Discover.
- [ ] The whole tour once, console open, with addresses used only for this run (Core sends at most 3 mails per address in 15 minutes).

**Reset after the rehearsal** [target: no prod reset target exists]: `docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod down`, then `docker volume rm agora_core-db-prod-data agora_vms-db-prod-data agora_es-prod-data agora_es-prod-snapshots`, then `make evaluate`, `make superuser-create`, `make seed-evaluation`. Vault stays, so no new keys are needed. Results already anchored on Fuji stay there, which is expected.

### Morning

- [ ] `make evaluate` (unseal key + operator password; `docs/RUNBOOK.md` Part 3). `git describe --tags` prints the frozen tag and `git status --short` prints nothing.
- [ ] Teammate 1 creates motion A (Owner vote), and `owner1` and `owner2` vote, at least 35 minutes before the evaluator sits down (the 30-minute window, then the seal and its anchor on Fuji). Sign: before the tour starts, A shows its sealed result, and its receipt, downloaded as `owner1`, loads as valid on `https://localhost:8443/verify`.
- [ ] Teammate 1 checks that the seeded draft "Replace the entrance door" (motion B, Owner vote) is still a draft after the final reset and `make seed-evaluation`; a seed rerun leaves an existing motion as it is. Its window is set and it is published only after the evaluator claims 3B, after Act 2.3 (Part 2).
- [ ] Each presenter has their files open and knows how to rebuild one service: `docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod up -d --build <service>`.

### T-30 minutes

- [ ] `make test-smoke-prod` passes, at least one minute before the evaluator registers (its last step uses up the login limit for a minute).
- [ ] Chrome: open `https://localhost:8443` and `https://localhost:5601` once and accept the self-signed certificate.
- [ ] Tabs: the app (signed out), Mailpit (emptied), Kibana (signed in), the console open and cleared.
- [ ] Teammate 2 has a terminal in `agora/`. Start `make superuser` at Act 3.5, not earlier: its session lasts 15 minutes.
