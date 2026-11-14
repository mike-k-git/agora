# Integration status: frontend ↔ Core

What is wired today, endpoint by endpoint. A point-in-time reading: the rules are
in `docs/BACKEND-CONTRACT.md`.

Read from source on 2026-11-04 against `origin/main` (`cc417bb`) plus the ballot work
on `feat/191-ballot-cast-withdraw`.

---

## 1. What Core serves

**Registered in `core/backend/src/app.ts`, so reachable today:**

| Module | Endpoints |
|---|---|
| `auth` | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/account-erasure`, `GET`/`PATCH /auth/me` |
| `organizations` | `GET /organizations`, `GET`/`PATCH /organizations/{id}`, `POST /organizations/{id}/units`, `PATCH`/`DELETE /units/{id}` |
| `memberships` | `POST /organizations/{id}/memberships`, `PATCH /memberships/{id}` |
| `notifications` | `GET /notifications?cursor=`, `POST /notifications/read` (#362) |
| `invitations` | `POST`/`GET /organizations/{id}/invites`, `DELETE /invites/{id}`, `POST /invites/claim`, `GET /organizations/{id}/memberships` |
| `organization-requests` | `POST /organizations/requests`, `GET /organization-requests`, `PATCH /organization-requests/{id}` |

Plus `/health` and `/ready`.

**Written but not registered, so they answer 404:**

| Routes | Where | State |
|---|---|---|
| `POST`/`GET /motions`, `GET`/`PATCH /motions/{id}`, `POST /motions/{id}/publish` | `motions/catalog-routes.ts`, `publication-routes.ts` | registered by #315; publication does not open a vote |
| `POST /motions/{id}/ballots`, `DELETE /motions/{id}/ballots/{unitId}` | `motions/ballot-routes.ts`, merged in #300 | frontend agreement given; registration needs the #132 gates |

Results and the receipt download have no Core route yet. Their contract is B07 on
#276. Proposals, bylaws, search, settings, the dashboard and chat have no
endpoints at all.

---

## 2. What the frontend calls

Legend: ✅ working · 🟡 written to the contract, waiting for Core · 🎭 demo store only

| Caller | BFF | Core | |
|---|---|---|---|
| `login`, `logout`, `register` (actions) | — | `/auth/login`, `/auth/logout`, `/auth/register` | ✅ |
| refresh, on demand | `upstreamAuth` | `/auth/refresh` | ✅ rotates, collapses concurrent spends, re-issues the cookie |
| `refreshAccess`, switches (actions) | — | `GET /auth/me` | ✅ read at login, on each switch, on opening the app and on return to the tab |
| `claimInvite` (action) | — | `POST /invites/claim` | ✅ |
| `requestOrganization` (action) | — | `POST /organizations/requests` | ✅ one pending request; a second gets Core's 409 |
| `listOrganizationRequests`, `withdrawOrganizationRequest` (actions) | — | `/organizations/requests/mine`, `/organizations/requests/{id}` | 🟡 proposed, not accepted (`BACKEND-CONTRACT.md` §5) |
| `getSession` | `/api/session` | — | ✅ local, reads the cookie |
| `getUnits`, `getUnit` | `/api/units` | `GET /organizations/{id}` + `/memberships` + `/invites` | ✅ assembled; no weight and no name |
| `createUnit` | `POST /api/units` | `POST /organizations/{id}/units` | ✅ |
| `deleteUnit` | `DELETE /api/units/{unitId}` | `DELETE /units/{id}` | ✅ Core's 409 for any membership or invite row is shown as written |
| `addResident` | `POST /api/units/{unitId}` | `/memberships` **or** `/invites` | ✅ seats a known account, invites an unknown one |
| `revokeInvite`, `endMembership` | `/api/units/{unitId}/…` | `DELETE /invites/{id}`, `PATCH /memberships/{id}` | ✅ |
| `getEstate`, `updateBuilding` | `/api/estate` | `GET`/`PATCH /organizations/{id}` + reads | ✅ organization settings and the dashboard |
| `deleteOrganization` | `DELETE /api/organizations/{orgId}` | `DELETE /organizations/{id}` | 🟡 proposed, not accepted |
| `getSettings` | `GET /api/settings` | `GET /auth/me` | ✅ the stored name parts. If they cannot be read, the page still renders with the form off |
| `updateProfile` | `PATCH /api/settings` | `PATCH /auth/me` | ✅ only the parts that changed |
| `getMotionPage` | `GET /api/motions` | `GET /motions` | ✅ one building, by cursor |
| `getMotion` | `GET /api/motions/{id}` | `GET /motions/{id}` | ✅ |
| `createMotionDraft` | `POST /api/motions` | `POST /motions` | ✅ strict body, no publish flag |
| `saveMotionDraft` | `PATCH /api/motions/{id}` | `PATCH /motions/{id}` | ✅ only what changed |
| `publishMotion` | `POST /api/motions/{id}/publish` | `POST /motions/{id}/publish` with `{}` | ✅ |
| `openBallotPass` | `POST /api/motions/{id}/ballots/pass` | — | ✅ BFF only: a ten-minute pass for this ballot, checked by the two routes below (428 without it). Through nginx and the WAF on 2026-11-06 |
| `castBallot` | `POST /api/motions/{id}/ballots` | `POST /motions/{id}/ballots` | 🟡 `salt` stops at the BFF; 501 until the route is registered |
| `withdrawBallot` | `POST /api/motions/{id}/ballots/withdrawal` | `DELETE /motions/{id}/ballots/{unitId}` | 🟡 the unit stays out of nginx's log; 501 until the route is registered |
| `getMotionShowroom`, `cancelMotion`, `sealMotion` | `/api/motions/{id}/…` | — | 🎭 demo only; results wait for B07 |
| `getNotifications` | `GET /api/notifications?cursor=` | `GET /notifications?cursor=` | ✅ Core's page `{items, nextCursor}` becomes the app's notices; one outside the buildings in scope is left out. Through nginx and the WAF on 2026-11-14: 55 notices in two pages, "Load more" reads the second |
| `markNotificationsRead` | `POST /api/notifications` | `POST /notifications/read` | ✅ `{notificationIds}`, 1 to 50, all or none. Opened notices queue in the browser and go out together: after 10 s, at 50, when the page is hidden (`keepalive`), and on the next load. Through nginx and the WAF on 2026-11-14: one opened notice stays read after a reload, and "mark all" sends 53 ids as batches of 50 and 3 |
| `exportAccount` | `POST /api/account/export` | `POST /auth/account-export` | 🟡 Core's file as a `private, no-store` attachment; 501 until #358 merges |
| proposals, bylaws, search, dashboard, chat | `/api/…` | — | 🎭 no upstream |

🟡 needs no frontend change once the route exists. Until then the BFF answers
`501` and the screen says "not available yet (HTTP 404)". Registering a
route is not the same as accepting a payload: these calls already send the
accepted shape, and the old shape is gone.

### Adding a resident takes whichever of two routes works

`POST /organizations/{id}/memberships` places a person directly and takes a
`userId`, which Core serves on the membership list. So anybody who has ever held
a unit in the building can be seated at once. Nothing turns an arbitrary email
into a user, so a stranger is invited instead.

Two things to know: invite tokens are not delivered (Core has a mail service, but
invitations do not use it yet, so the administrator passes the link on by hand),
and `claimInvite` does not compare the invited address with the caller's (#219),
so the link is a bearer credential. The UI says so.

---

## 3. Known limits

| Limit | Consequence | Where it gets fixed |
|---|---|---|
| The language choice is a cookie, not an account field | It stays on one device | `locale` on `/auth/me` in Core |
| Core answers in English, and its emails are English | Known sentences are translated at the BFF. A new one stays English until it is added to `lib/i18n/server-messages.ts` | That table, and Core for the emails |
| Motions stop at `PUBLISHED` | Drafts, edits and publication ran through nginx and the WAF on 2026-11-04, but nothing opens a motion yet, so no ballot appears on the live stack | OPEN and governance (#132) |
| A ballot on a live motion says "not available yet", and results and receipts show nothing | Honest, but no vote can finish in the browser yet | ballot registration (#132), #276 |
| Ballots have not run against a registered Core route | The contract was checked by running the real `ballot-routes.ts` in the Core container, against a synthetic ballot service | #132, then a live run |
| No CSP or `frame-ancestors` | Another site can frame the app. Writes are safe: every mutating `/api/*` needs our `Origin` (`src/proxy.ts`), Server Actions get Next's own check | security headers work, before live voting |
| No timeout on BFF → Core calls | A hung Core means a long wait. A ballot that loses its connection already counts as unknown | once #132 G2 has measured what a ballot may take |
| WAF refuses `<script>`, `onload=` and `../` in free text | Motion text with those gets a 403, and the form explains it. Other tags such as `<b>`, apostrophes, `select`, `union`, `&`, `<` and long text pass (checked on the dev stack, 2026-11-04) | infra's decision; the screen explains the refusal |
| Refresh collapse is per Node process | Several instances can race; the worst case is a forced sign-in | if the deployment scales out |
| API types are hand-written | Two services can drift until a schema parse fails | Core publishes OpenAPI; generating types is open |
| Dashboard reads the rich demo shape | No live dashboard | its own Core endpoints |
| A building waiting for deletion is locked only on its settings page | The rest of the app needs Core's rules first | if Core accepts a waiting period |

Already right, and worth keeping: the Core token never reaches client JavaScript;
a tampered cookie is a `401`; developer hints cannot leak from a production
bundle; the dev gallery is a 404 in production; login is rate-limited in nginx.

---

## 4. What each side does next

### Core

| | |
|---|---|
| 1 | Open motions: roster, OPEN and governance (#132) |
| 2 | Register the ballot routes, once the #132 gates are met |
| 3 | Scoped result and receipt routes, after B07 (#276) |
| 4 | Check the invited address on claim (#219) |
| 5 | Merge the data export route `POST /auth/account-export` (#358, #124) |
| 6 | A saved language on the account: `locale` on `GET` and `PATCH /auth/me` |

### Frontend

| | |
|---|---|
| 1 | A live run of ballots, once Core registers the routes |
| 2 | A live run of the export screen once #358 merges: the file, and the confirmation mail in Mailpit. Built against `core/backend/docs/account-export.md`: `POST /api/account/export` passes Core's file through as `private, no-store` |
| 3 | Security headers, before live voting |
| 4 | Clean console and validation table (#198) |
| 5 | Browser flow tests on the runner from #270 (#197) |

### Both

Voting weight per unit has no column on `units`, and the frozen roster holds one
(`motion_roster_units.weight`). Where the weight comes from is a governance
question, and the frontend refuses to invent a number.
