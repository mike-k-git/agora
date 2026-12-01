# Agora — Product Shape

What the product is, who uses it, and what every page does.
Written for a new team member who was not part of the design discussions.

---

## What Agora is

Agora is a governance and communication platform for residential
buildings. It gives residents a permanent, trustworthy record of every
decision their building has made, and gives them a structured way to
influence future decisions.

The core promise: no rule exists without a vote, no vote disappears, and
every resident can see exactly what was decided and why.

---

## What Agora is not

- **Not a communication platform.** No private messages, no
  admin-to-resident direct notices in v1.
- **Not a financial management tool.** No bank integration, no
  contribution tracking in v1.
- **Not a legal document generator.** Bylaw amendment drafts are
  informational aids for a notary, not legally binding outputs.
- **Not a public platform.** All content is private to authenticated
  members of a specific organization.

---

## Who uses it

| Role | Description |
|---|---|
| **Platform operator** | Approves or rejects organization requests from a terminal, through Core's endpoints; approval makes the requester the first admin. It is a Core account whose ID is listed in `SUPERUSER_USER_IDS`. |
| **Infra operator** | Runs the server. From a terminal, recovers stuck deliveries and failed seals, and cancels a motion that couldn't run (voting never opened). Admins have no such powers. |
| **Building admin** | Manages units, assigns owners and tenants, publishes motions (proposals and bylaws are postponed). One or more per building. |
| **Owner** | Holds at least one unit. Votes on `OWNER_VOTING` motions. Falls back to tenant-eligible voting on `TENANT_VOTING` motions if their unit has no active tenant. |
| **Tenant** | Occupies a unit. Votes on `TENANT_VOTING` motions. |

All resident roles share the same page structure with permissions
surfaced contextually. Admins see everything residents see, plus their
management dashboard.

---

## Global navigation

Persistent header, visible on all authenticated pages:

- **Logo / home link** — returns to Dashboard
- **Global search bar** — lands on the Search Results page
- **Notification bell** — shows unread count, opens notification drawer; updates live, without a reload
- **Account menu** — profile, settings, logout

---

## Pages

---

### Login / Register

Entry point for all users. The public pages are the landing page, login,
registration, the privacy policy, the terms and the receipt check (`/verify`);
everything else is behind authentication (`core/frontend/src/app/(marketing)/`).

**Contents:**

- Email + password login form
- No second factor: 2FA was dropped (#199, closed as not planned)
- Email confirmation before the first login — not built (#219)
- Forgot password (reset by email) — not built (#219)
- Register link — self-registration creates an account; unit assignment
  is completed by the admin afterward. An invite link pre-fills the
  invited email, locked; registering from it confirms the email and joins
  the unit. Not built: registration takes no invite; the new account claims
  the invite on `/welcome` or `/join`, and Core accepts it only when the
  account's email is the invited address
- Google OAuth sign-in is deferred

---

### Dashboard (Home)

Personal overview and entry point to everything relevant today.

**Contents:**

- Identity card: role and unit ("Tenant in unit 3B" / "Owner of
  unit 101") with building name
- Active motions the unit is eligible to vote on, with voting status
  (voted / not yet voted) and time remaining
- Recent notifications (last 3–5, with link to full notification feed)
- Open proposals with the highest net reaction score (top 3, with link
  to Proposals page) — postponed with proposals
- Quick links to all main sections

Against Core, the dashboard shows the identity card and the buildings the
account belongs to. The motion, notification and proposal summaries come only
from the demo store: Core serves no dashboard route.

---

### Motions

The primary governance surface.

#### Motion list

Two tabs: **Active** (status `PUBLISHED`, `OPEN`, `SEAL_IN_PROGRESS` shown as "finalising results", or `SEAL_FAILED`; `core/backend/src/modules/motions/catalog-service.ts`) and
**Past** (all closed or cancelled motions). `DRAFT` and `IN_PROGRESS` are
admin-only preparation states.

Each card shows:

- Title
- Motion type badge (`TENANT VOTE` / `OWNER VOTE`)
- Status badge
- Quorum threshold
- Scheduled open and close times
- Voting status for this unit (voted / not yet voted) — active motions
  only

Past motion cards additionally show the final status (`CLOSED YES`,
`CLOSED NO`, `CANCELLED NO QUORUM`, or `CANCELLED BY ADMIN`) and a result
summary.

#### Motion detail

- Full description and explanation of what YES / NO mean for
  this specific motion
- Quorum threshold and participation requirement
- Voting window (open → close timestamps)
- If the motion affects a clause: original clause text and proposed new
  wording shown side by side — postponed with bylaws
- Attached file (if any), downloadable — stretch
- **Voting panel** (visible only during `OPEN` state, only to eligible
  units):
  - YES / NO buttons
  - Current selection highlighted if the unit has already voted
  - "Change vote" available until close
  - "Withdraw vote" available until close
  - Countdown to close time
- **From the closing time:** Core refuses ballots (VMS keeps no deadline)
  and the page shows "Finalising results" until the seal
- **After seal:** result summary, visible to every member — yes/no weights,
  how many units voted (not built yet, #231), quorum met or not, final status
- **Receipt:** "Download receipt" for your unit, and a link to the receipt
  check page
- **If voting never opened** (an operational error): the infra operator
  cancels it, and it shows as cancelled, like an admin cancellation, with no
  result

**Admin extras:**

- Cancel motion button (available in `PUBLISHED` or `OPEN`, only before
  the closing time; requires confirmation and a mandatory cancellation
  reason)
- A warning when a motion opened with less than 30 minutes left, offering
  to cancel it and create a new one
- The admin role never shows how a unit voted; an admin who is also an owner
  or tenant sees their own unit's ballot through that role
- Current lifecycle state visible in the status badge

#### Create motion (admin only)

Form fields:

- Title
- Description (what this motion is about; what YES / NO each
  mean for this vote)
- Motion type (`TENANT_VOTING` / `OWNER_VOTING`)
- Quorum threshold (percentage)
- Passing threshold (percentage)
- Scheduled publish date/time — not built: publishing is the admin's action
- Scheduled open date/time
- Scheduled close date/time — at least 30 minutes after opening
- Clause reference (optional): select an existing clause, paste
  proposed new wording — postponed with bylaws
- File attachment (optional) — stretch

Actions:

- **Save as draft** — motion saved in `DRAFT`, not visible to residents
- **Publish** — irreversible; confirmation dialog required. The draft moves
  to `PUBLISHED` in one step (no `IN_PROGRESS`; RFC.md, lifecycle), and a
  notification is sent to all eligible units.

Once published, no field can be edited. If a correction is needed, the
motion must be cancelled and a new one created.

---

### Bylaws

**Status (17/10): postponed.** Outside the evaluation scope; this section
stays as the design if bylaws come back.

The living rulebook of the building.

#### Current bylaws view

- All active clauses in clause-number order
- Each clause shows: clause number, current text, date last amended,
  and a link to the motion that produced the current version
- Repealed clauses hidden by default; a toggle shows them with
  strikethrough styling

#### Clause history

- Full amendment chain for a clause: original text → each superseding
  version → current version
- Each version linked to the motion that produced it and its seal date
- For repealed clauses: the repeal motion is shown, with a note if the
  clause was later revived under a new number

#### Bylaw ingestion (admin only)

Two paths, both ending in structured clause rows:

- **PDF upload:** admin uploads the existing bylaws PDF (retained as a
  reference artifact), then confirms or corrects clause boundaries in a
  verification step before any clause row is committed.
- **Manual entry:** admin adds clauses one by one (clause number +
  text).

No clause becomes active without explicit admin confirmation.

---

### Proposals

**Status (17/10): postponed.** Outside the evaluation scope; this section
stays as the design if proposals come back.

Democratic pressure and idea submission before things become formal
motions.

#### Proposal list

Two tabs: **Open** and **Archived**.

Open proposals are sorted by net reaction score (thumbs up minus thumbs
down). Each card shows:

- Title
- Submitter unit
- Thumbs up / thumbs down counts
- Submission date
- Thumbs up / thumbs down buttons (one reaction per unit, togglable)

#### Proposal detail

- Full proposal text
- Reaction summary
- Submission date and submitter unit
- If archived: archive reason and date, visible to all residents

#### Submit a proposal (all residents)

- Title field
- Body field (free text)
- Submit button

#### Admin moderation

- Archive button on each open proposal
- Archive reason is a mandatory field
- On archive: a building-wide notification is sent to all residents
  with the reason visible
- Archived proposals remain visible in the Archived tab (I1)

There is no technical link between a proposal and a motion. A proposal
can inspire a motion but the admin creates the motion independently.

---

### Residents

Building directory, visible to administrators only (`resident:view` is an
admin capability in `core/frontend/src/lib/auth/permissions.ts`, and Core lists
memberships to administrators only).

#### Resident list

- All active units in the building
- Each row: unit identifier, current owner name, current tenant name
  (or "no tenant"), unit status
- Inactive units (no owner assigned) visible to admin only

#### Unit detail

- Current owner and tenant
- Voting participation history for this unit (list of motions and
  whether the unit participated), visible to the unit only
- A unit sees its own participation and choice; no screen shows them to
  anyone else, admins included. After the seal, the building's totals can
  still allow an inference (D19)

#### Admin extras

- Add unit button
- Edit unit: invite an owner or tenant by email (held until they
  confirm); ownership passes from one owner to the next, never back to
  empty (account erasure is the exception, D11); a unit can be deleted only
  while no membership, current or ended, and no invite refers to it
- All changes to the unit list (additions, removals) trigger a
  building-wide notification

---

### Ask Agora (RAG chat)

**Status (17/10): dropped** for the evaluation: with bylaws postponed, there
is nothing to read.

Residents can ask natural language questions about the bylaws and
building history.

**Contents:**

- Chat interface (message input + scrolling response history)
- Example prompts shown on first load:
  - "Can I drill at midnight?"
  - "What was the last decision about the kids playground?"
  - "Is there a rule against wrong parking?"
  - "Who lives in apartment 4B?"
- Each response cites its source (clause number and version, or motion
  title and seal date)
- Session-based history — not persisted across logins in v1

**Context available to the LLM:**

1. Current active bylaws (latest active clause rows)
2. Building history (all sealed motions: title, description, result,
   clause before/after where applicable)

The LLM cannot trigger any write operation. All residents can access
this page.

---

### Search Results

Unified results for the global header search. Not built: Core has no search
route, and the frontend hides search against Core.

**Contents:**

- Search bar pre-filled with the current query
- Results in a single ranked list; each item clearly labelled with a
  type badge: `Motion` / `Resident` (`Bylaw` is postponed with bylaws)
- Clicking a result navigates to the relevant detail page
- Empty state with suggestions if no results found

Searches across: motion titles and descriptions, resident names and unit
identifiers (clause text is postponed with bylaws).

---

### Notifications

Full notification history for this unit.

**Contents:**

- Chronological list of all notifications
- Read / unread state; unread count shown on the bell icon in the header
- Each notification links to the relevant page
- No live updates: a WebSocket channel is out of scope for the evaluation
  (not built)

**Notification types:**

| Type | Trigger | Recipients |
|---|---|---|
| Motion published | Admin publishes a motion | All eligible units |
| Voting opens (not built yet) | Motion transitions to `OPEN` | All eligible units |
| Voting closing soon (not built yet) | 10 minutes before close | All eligible units |
| Motion result (not built yet) | Motion sealed | All units in the building |
| Proposal archived (postponed) (not built yet) | Admin archives a proposal | All units in the building |
| Unit list changed (not built yet) | Admin adds or removes a unit | All currently active units |

Core writes only the "Motion published" notification today
(`core/backend/src/modules/notifications/schema.ts`, `MOTION_PUBLISHED`).

"Voting closing soon" goes to every eligible unit, whether or not it has
voted. Choosing the recipients by who voted would reveal who took part (D19),
and Core holds no ballots. There is one reminder only, because voting lasts
30 minutes.

---

### Account / Settings

Personal account management.

**Contents:**

- Display name and email
- Change password — not built: Core has no route, and the control is hidden
- Export my data (GDPR)
- **GDPR — Delete Core account:** confirms the current password and immediately
  erases Core credentials and pseudonymizes the retained account. Password
  step-up supports password-backed accounts; provider reauthentication must be
  added before OAuth accounts are enabled. Erasure is irreversible.
  Registering the same email later creates an unrelated account with no
  inherited history or authority. Core applies these changes in one transaction:
  - **Erased:** email, name fields, password hash, OAuth identifiers, TOTP
    secret, all refresh sessions, current organization-admin assignments,
    invitations claimed by the account, and organization requests submitted by
    the account.
  - **Retained:** the pseudonymous account ID and lifecycle timestamps,
    membership and governance history, and notification rows. Core ends open
    memberships at erasure and clears notification read timestamps across the
    account's current and ended memberships. Other recipients' read state is
    unaffected. The unit's voting history remains.
  The immutable Core erasure event and any VMS tombstone retain the
  pseudonymous account ID indefinitely under the pre-MVP policy to prevent
  delayed commands or restored backups from recreating identity links.
  No separate record of the erased admin assignments is kept. An organization
  may remain without an admin: no route adds an administrator to an existing
  organization, so its members keep using it, but nobody can open motions or
  change its units and residents (a known gap, accepted for the evaluation).
  Unclaimed invitations remain, including ones addressed to the same email.
  Core does not search arbitrary free text. Core durably queues VMS identity
  removal and returns success after committing the local transaction.
  Delivery to VMS runs only when `ERASURE_DELIVERY_ENABLED=true` and defaults
  to `false`
  (`docker-compose.base.yml`).
  VMS clears only the person link: frozen unit eligibility and weight remain,
  and erasure itself does not change the unit's current ballot. Another
  authorized co-owner may still change that ballot before sealing. An
  owner-less unit therefore remains in an already-frozen motion's headcount
  denominator, or contributes its frozen weight under weight-basis quorum, but
  is excluded from future rosters. VMS cannot revoke an issued capability JWT;
  it may remain usable until VMS applies the erasure command or its effective
  acceptance window ends, at most 330 seconds from issuance.

---

## Admin dashboard

Admins see all resident pages with additional controls surfaced inline
(documented per page above). Additionally:

### Building overview (admin home)

- Active unit count (active / inactive)
- Open motions count
- Recent admin action log (unit added, motion published, proposal
  archived)
- `SEAL_FAILED` alert banner if any motion is in that state

Against Core, the admin home shows each building's unit counts
(`GET /api/estate`). The motion count, the action log and the banner come only
from the demo store.

### Seal failure recovery

If a motion enters `SEAL_FAILED` state:

- Alert banner appears on the admin home page and on the motion detail
  page
- The infra operator resumes the seal from a terminal; admins have no
  retry button
- The tally is always recomputable from `ballot_event` rows regardless
  of on-chain anchor status
