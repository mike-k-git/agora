// TEMP: written by hand until the backend ships an OpenAPI spec to generate from.
// Do not hand-extend this file with speculative fields — only add what a
// screen actually consumes right now.

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/**
 * How someone holds a unit. Not nullable: a tenure without a role is not a
 * tenure, and "belongs to this building without holding a unit" is expressed by
 * an empty `OrgMembership.units` instead.
 */
export type UnitRole = "OWNER" | "TENANT";

/**
 * Which set of responsibilities the viewer is currently acting under.
 *
 * A panel is not a second account — the same person switches between them. It
 * decides three things at once: which buildings are selectable, which
 * navigation is shown, and which capabilities are granted (see
 * `src/lib/auth/permissions.ts`).
 *
 * Casting a ballot belongs to the resident panel alone. An administrator who
 * also owns a unit votes by switching panels rather than by holding both sets
 * of rights at the same moment, which keeps "who runs the vote" and "who votes"
 * separable in the record.
 */
export type Panel = "resident" | "admin";

/**
 * The `activeOrgId` value meaning "every building in the current panel".
 *
 * Only the aggregate surfaces — the dashboard and notifications — can render
 * it. Anything scoped to one building refuses the request (`409`) and the UI
 * asks for a building first.
 */
export const ALL_BUILDINGS = "ALL";

/**
 * Which building a record belongs to.
 *
 * Every summary that can appear in an aggregated list carries one. The lists
 * span buildings whenever the viewer has selected all of them, and a record
 * that cannot say where it is from is unreadable in that situation.
 */
export type OrgRef = { id: string; name: string };

/**
 * One unit the account holds, in one building.
 *
 * `unitId` is nullable while `unitRole` is not, because the backend allows that
 * combination: a membership row can name a role and no unit. Such a tenure puts
 * its holder in the resident panel — they are a resident of the building — but
 * gives them nothing to sign a ballot with. Every site that needs a ballot
 * branches on it rather than skipping it silently.
 */
export type UnitMembership = {
  membershipId: string;
  unitId: string | null;
  /** Unit identifier shown in the UI, e.g. "3B". Null when the unit has none. */
  unit: string | null;
  unitRole: UnitRole;
};

/**
 * One building the account belongs to. Role and administrator rights are held
 * per building — being an administrator of one says nothing about another.
 *
 * `units` is a list because one person can hold several units in the same
 * building: owning 1A and renting 5B is an ordinary arrangement, and the two
 * tenures carry different rights. Collapsing them into a single "primary" unit
 * loses one of the two, which is a data loss the backend was reworked to
 * prevent. Nothing on this side may reintroduce it.
 *
 * It may also be empty. An administrator who lives elsewhere belongs to the
 * building without holding anything in it.
 *
 * `orgName` and `orgAddress` are nullable because the columns are. No API write
 * path produces null today, but a name is what the switcher sorts by, and a
 * building that cannot be sorted must still be listed.
 */
export type OrgMembership = {
  orgId: string;
  orgName: string | null;
  orgAddress: string | null;
  isAdmin: boolean;
  units: UnitMembership[];
};

/**
 * Who the viewer is, plus which building they are currently looking at.
 *
 * There is exactly one copy of every per-building fact, and it lives in
 * `memberships`. `activeOrgId` only names which entry is in play — it does not
 * repeat that entry's fields. Call `activeMembership` to resolve it.
 *
 * This shape is what a session cookie carries, what `GET /api/session`
 * returns, and what the client auth context holds. Server-side code works with
 * `Viewer` (see `src/lib/auth/viewer.ts`), which flattens the active
 * membership once so selectors can read `viewer.orgId` directly.
 */
export type AuthIdentity = {
  userId: string;
  /**
   * Null when the source of truth has no name for the account. Screens fall
   * back to the email, which is the only other thing that identifies a person.
   */
  name: string | null;
  email: string;
  /** Which set of responsibilities the viewer is acting under. */
  panel: Panel;
  /**
   * Names the entry in `memberships` the whole app is scoped to,
   * `ALL_BUILDINGS` for the aggregate scope, or **null when there is nothing
   * to scope to** — see `memberships`.
   */
  activeOrgId: string | null;
  /**
   * Which unit of the active building the session stands in, or null when
   * there is no single one to stand in — the aggregate scope, a building
   * administered but not lived in, an account with nothing yet.
   *
   * Held units are per building, so this is only meaningful together with
   * `activeOrgId`, and `selectScope` keeps the two consistent: changing the
   * building re-picks the unit rather than carrying a stale one across.
   */
  activeUnitId: string | null;
  /**
   * Every building this account belongs to.
   *
   * **May be empty**, and that is a real state rather than an error: a new
   * account belongs to nothing until an administrator adds it to a building or
   * it is granted one of its own. Such a session is valid — the person is who
   * they say they are — and `src/proxy.ts` sends it to `routes.welcome`
   * instead of into an app whose every screen is scoped to a building.
   *
   * When memberships is empty, `activeOrgId` is null and the panel means
   * nothing yet.
   */
  memberships: OrgMembership[];
};

/** Whether this session can reach the app at all, or only the welcome page. */
export function hasBuilding(identity: AuthIdentity): boolean {
  return identity.memberships.length > 0;
}

/**
 * The buildings selectable in a panel.
 *
 * Administering a building and living in one are independent facts, so the two
 * panels see overlapping — not nested — sets. Someone can administer one
 * building, own a unit in a second and rent in a third; each panel lists only
 * the buildings where that panel means anything.
 */
export function panelMemberships(
  memberships: OrgMembership[],
  panel: Panel,
): OrgMembership[] {
  return memberships.filter((m) =>
    panel === "admin" ? m.isAdmin : m.units.length > 0,
  );
}

/** Whether the account has anything to do in this panel at all. */
export function canUsePanel(memberships: OrgMembership[], panel: Panel): boolean {
  return panelMemberships(memberships, panel).length > 0;
}

/**
 * Resolves the active building, or null when the viewer selected every
 * building at once.
 *
 * A concrete id that is not among the memberships throws rather than falling
 * back to the first one: that state is a bug or a forged cookie, and silently
 * showing a different building's data would be worse than failing.
 */
export function activeMembership(identity: AuthIdentity): OrgMembership | null {
  if (identity.activeOrgId === ALL_BUILDINGS || identity.activeOrgId === null) {
    return null;
  }

  const active = identity.memberships.find((m) => m.orgId === identity.activeOrgId);
  if (!active) {
    throw new Error(
      `Session is scoped to "${identity.activeOrgId}", which is not among its memberships.`,
    );
  }
  return active;
}

export function isAuthIdentity(payload: unknown): payload is AuthIdentity {
  if (typeof payload !== "object" || payload === null) return false;
  const candidate = payload as AuthIdentity;

  if (
    typeof candidate.userId !== "string" ||
    (candidate.name !== null && typeof candidate.name !== "string") ||
    typeof candidate.email !== "string" ||
    (candidate.activeOrgId !== null && typeof candidate.activeOrgId !== "string") ||
    (candidate.activeUnitId !== null && typeof candidate.activeUnitId !== "string") ||
    (candidate.panel !== "resident" && candidate.panel !== "admin") ||
    !Array.isArray(candidate.memberships) ||
    !candidate.memberships.every(isOrgMembership)
  ) {
    return false;
  }

  // An account that belongs to nothing yet is a valid session with nothing to
  // scope. It must not also claim a building — that combination is a forged or
  // stale cookie, not a person waiting to be added to one.
  if (candidate.memberships.length === 0) {
    return candidate.activeOrgId === null && candidate.activeUnitId === null;
  }

  // With memberships, the panel has to be one the account can actually act in,
  // and the active building has to be selectable inside it. Checking both here
  // means a tampered cookie is rejected as `401` rather than producing a screen
  // whose navigation and rights disagree.
  const scope = panelMemberships(candidate.memberships, candidate.panel);
  if (scope.length === 0) return false;

  return (
    candidate.activeOrgId === ALL_BUILDINGS ||
    scope.some((m) => m.orgId === candidate.activeOrgId)
  );
}

/**
 * These two validate the session cookie on every read, so they are written to
 * be **exactly as permissive as the shape above** and no more. A check that is
 * stricter than what the backend can legally send — a name that must be a
 * string, a unit id that must be present — signs people out with a `401` and no
 * explanation, which is indistinguishable from a broken login.
 */
function isOrgMembership(value: unknown): value is OrgMembership {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as OrgMembership;

  return (
    typeof candidate.orgId === "string" &&
    (candidate.orgName === null || typeof candidate.orgName === "string") &&
    (candidate.orgAddress === null || typeof candidate.orgAddress === "string") &&
    typeof candidate.isAdmin === "boolean" &&
    Array.isArray(candidate.units) &&
    candidate.units.every(isUnitMembership)
  );
}

function isUnitMembership(value: unknown): value is UnitMembership {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as UnitMembership;

  return (
    typeof candidate.membershipId === "string" &&
    (candidate.unitId === null || typeof candidate.unitId === "string") &&
    (candidate.unit === null || typeof candidate.unit === "string") &&
    (candidate.unitRole === "OWNER" || candidate.unitRole === "TENANT")
  );
}

/* ------------------------------------------------------------------ */
/* Motions                                                             */
/* ------------------------------------------------------------------ */

export type MotionType = "TENANT_VOTING" | "OWNER_VOTING";

/**
 * Mirrors the `motion_status` enum in `core/backend/prisma/schema.prisma`.
 *
 * Kept exhaustive rather than trimmed to what the screens use today: the
 * badge map below is a `Record<MotionStatus, …>`, so a status the backend can
 * emit and the frontend has never heard of is a type error here rather than a
 * blank badge in production.
 *
 * Cancellation is two values because the two have different authors — a vote
 * that failed to reach quorum was cancelled by the rules, one cancelled by an
 * administrator was cancelled by a person, and the record has to say which.
 */
export type MotionStatus =
  | "DRAFT"
  | "IN_PROGRESS"
  | "PUBLISHED"
  | "OPEN"
  | "SEAL_IN_PROGRESS"
  | "CLOSED_YES"
  | "CLOSED_NO"
  | "CANCELLED_NO_QUORUM"
  | "CANCELLED_BY_ADMIN"
  | "SEAL_FAILED";

export type VoteChoice = "YES" | "NO" | "ABSTAIN";

export type MotionSummary = {
  id: string;
  org: OrgRef;
  title: string;
  motionType: MotionType;
  status: MotionStatus;
  quorumThreshold: number;
  opensAt: string;
  closesAt: string;
  /** Whether any unit of the viewer's is on the roster for this motion. */
  isEligible: boolean;
  /**
   * One entry per unit the viewer may vote with here, in the order the units
   * are held. Empty when none of theirs is on the roster.
   */
  myBallots: UnitBallot[];
};

/**
 * One ballot in one motion, belonging to one unit.
 *
 * The vote is the unit's, not the person's: `docs/BACKEND-CONTRACT.md` §2.2
 * settles it as one ballot per unit, and weight is a property of the unit. So
 * somebody holding two flats in a building casts two ballots and may cast them
 * differently — which is not an edge case but the reason a co-owner buys a
 * second flat's vote along with the flat.
 *
 * `choice` is null until that unit has voted. A unit with no ballot cast is not
 * an abstention: abstaining is a recorded choice that counts towards quorum.
 */
export type UnitBallot = {
  unitId: string;
  /** Unit number as shown, e.g. "3B". */
  unit: string;
  choice: VoteChoice | null;
};

/**
 * What a motion would do to the bylaws.
 *
 * There is no endpoint that edits a clause. Every change — new wording, a new
 * rule, or striking one out — is proposed as a motion and takes effect only if
 * the building votes it through. The rulebook therefore never contains a line
 * nobody agreed to.
 */
export type MotionAmendment =
  | {
      kind: "amend";
      clauseId: string;
      clauseNumber: string;
      currentText: string;
      proposedText: string;
    }
  | { kind: "repeal"; clauseId: string; clauseNumber: string; currentText: string }
  | { kind: "new"; clauseNumber: string; title: string; proposedText: string };

/** The same change as the author states it, before the server fills in context. */
export type CreateMotionAmendment =
  | { kind: "amend"; clauseId: string; proposedText: string }
  | { kind: "repeal"; clauseId: string }
  | { kind: "new"; clauseNumber: string; title: string; proposedText: string };

/**
 * A change hanging over a clause: raised, not yet decided.
 *
 * It rides on the clause rather than only on the motion so that the rulebook
 * can show it in place. Reading a rule that is about to change and not being
 * told so is the failure this prevents.
 */
export type PendingAmendment = {
  motionId: string;
  motionTitle: string;
  kind: "amend" | "repeal";
  /** The wording that would replace the current text. Empty for a repeal. */
  proposedText: string;
  /** Voting closes then; the change cannot take effect before it. */
  effectiveAt: string;
  motionStatus: MotionStatus;
};

export type MotionDecision = {
  yesWeight: number;
  noWeight: number;
  abstainWeight: number;
  totalEligibleWeight: number;
  participatedWeight: number;
  quorumMet: boolean;
  sealedAt: string;
  anchoredTx: string | null;
};

export type MotionDetail = MotionSummary & {
  description: string;
  choiceMeaning: { yes: string; no: string; abstain: string };
  publishedAt: string | null;
  amendment: MotionAmendment | null;
  attachment: { name: string; sizeLabel: string } | null;
  cancellationReason: string | null;
  decision: MotionDecision | null;
};

export type CreateMotionInput = {
  /**
   * Which building the motion belongs to. Explicit rather than taken from the
   * session, because the session may be scoped to every building at once — and
   * "whichever one happens to be active" is not a good enough answer for an act
   * that will be put to a vote.
   */
  orgId: string;
  title: string;
  description: string;
  motionType: MotionType;
  quorumThreshold: number;
  opensAt: string;
  closesAt: string;
  amendment: CreateMotionAmendment | null;
};

/* ------------------------------------------------------------------ */
/* Bylaws                                                              */
/* ------------------------------------------------------------------ */

export type ClauseStatus = "active" | "superseded" | "repealed";

export type ClauseSummary = {
  id: string;
  org: OrgRef;
  clauseNumber: string;
  title: string;
  text: string;
  status: ClauseStatus;
  lastAmendedAt: string | null;
  /** Motion that produced the current version, if any. */
  sourceMotion: { id: string; title: string } | null;
  /** A raised, undecided change to this clause. */
  pendingAmendment: PendingAmendment | null;
};

export type ClauseVersion = {
  id: string;
  text: string;
  status: ClauseStatus;
  sealedAt: string | null;
  sourceMotion: { id: string; title: string } | null;
};

export type ClauseDetail = ClauseSummary & {
  /** Oldest first: original text → each superseding version → current. */
  history: ClauseVersion[];
};

/* ------------------------------------------------------------------ */
/* Proposals                                                           */
/* ------------------------------------------------------------------ */

export type ProposalStatus = "open" | "archived";

export type Reaction = "up" | "down";

export type Proposal = {
  id: string;
  org: OrgRef;
  title: string;
  body: string;
  status: ProposalStatus;
  submittedByUnit: string;
  createdAt: string;
  upCount: number;
  downCount: number;
  /** The viewer's unit's current reaction, null if none. */
  myReaction: Reaction | null;
  archiveReason: string | null;
  archivedAt: string | null;
};

export type CreateProposalInput = {
  orgId: string;
  title: string;
  body: string;
};

/* ------------------------------------------------------------------ */
/* Residents                                                           */
/* ------------------------------------------------------------------ */

export type UnitStatus = "active" | "inactive";

/** The two seats a unit has. */
export type ResidentRole = "owner" | "tenant";

export type UnitSummary = {
  id: string;
  org: OrgRef;
  unitNumber: string;
  ownerName: string | null;
  tenantName: string | null;
  status: UnitStatus;
  /**
   * Participation quota, or `null` when the source of truth does not hold one.
   *
   * Nullable rather than defaulted: a share of the vote is a governance fact,
   * and `1` or `0` would render as one. Core has no weight column today
   * (`docs/BACKEND-CONTRACT.md` §2.1), so the screens print "—" for the share
   * instead of a number nothing stands behind.
   */
  votingWeight: number | null;
};

/**
 * A new unit in a building.
 *
 * `orgId` is explicit for the same reason `CreateMotionInput.orgId` is: the
 * session may be scoped to every building at once, and a unit has to be added
 * to one in particular. The handler checks it against the viewer's own
 * memberships, so naming a building is a request, not an authorisation.
 *
 * `name` is optional and `number` is not, matching Core: the number is what the
 * building calls the unit and what the directory sorts by; a name is a label
 * somebody may add on top of it.
 */
export type CreateUnitInput = {
  orgId: string;
  number: string;
  name?: string;
};

export type UnitParticipation = {
  motionId: string;
  motionTitle: string;
  sealedAt: string | null;
  participated: boolean;
  /** Only populated when the viewer is looking at their own unit. */
  ownChoice: VoteChoice | null;
};

/**
 * Someone invited to a unit who has not accepted yet.
 *
 * An invitation is not an assignment. Nobody is put into a building by another
 * person's click: the invitation names an address and a role, and the person
 * decides. Until they do, the unit is unchanged and this is all there is to
 * show for it.
 */
export type UnitInvite = {
  inviteId: string;
  email: string;
  role: ResidentRole;
  expiresAt: string;
};

/**
 * A freshly created invitation, and the credential that claims it.
 *
 * `claimToken` is returned **once**, at creation, and never again — only its
 * hash is stored. Whoever holds it can claim the unit, under whatever account
 * they are signed into, because the backend does not check the address it was
 * addressed to. It is a credential, not a convenience link, and the screen that
 * shows it says so.
 */
export type CreatedInvite = {
  invite: UnitInvite;
  claimToken: string;
};

/**
 * What adding a resident actually did.
 *
 * One administrative action, two outcomes, because the building either already
 * knows the person or does not. Somebody who has ever held a unit here can be
 * placed in another one at once — their account is already identified, so there
 * is nothing to accept. A stranger cannot be placed by anybody's click and is
 * invited instead, which is also the only thing Core can do for an address it
 * has never seen.
 *
 * The administrator does not choose between the two. They name a person and a
 * seat; which path that takes is a fact about the building, not a decision, and
 * the screen reports what happened rather than asking first.
 */
export type ResidentAdded =
  | { outcome: "assigned"; occupant: UnitOccupant }
  | { outcome: "invited"; invite: UnitInvite; claimToken: string };

/**
 * Somebody who holds this unit right now.
 *
 * A list rather than two named seats, because the backend does not enforce the
 * two-seat shape this app draws: nothing stops a unit from having two active
 * owners, and `UnitSummary.ownerName` shows whichever one is found first. The
 * detail screen lists them all, so a second owner is visible rather than
 * silently dropped.
 *
 * `membershipId` is what ends a tenure. Ending it is a `validTo`, not a
 * deletion: who lived where is part of the governance record and outlives the
 * living there.
 */
export type UnitOccupant = {
  membershipId: string;
  /** The email, which is all Core serves to identify a neighbour. */
  email: string | null;
  role: ResidentRole;
  /** When the tenure began, when the backend records it. */
  since: string | null;
};

export type UnitDetail = UnitSummary & {
  isOwnUnit: boolean;
  participation: UnitParticipation[];
  /** Everyone holding this unit right now, owners and tenants together. */
  occupants: UnitOccupant[];
  /** Invitations to this unit that are still waiting to be accepted. */
  pendingInvites: UnitInvite[];
};

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export type NotificationType =
  | "MOTION_PUBLISHED"
  | "VOTING_OPENED"
  | "VOTING_CLOSING_SOON"
  | "MOTION_RESULT"
  | "PROPOSAL_ARCHIVED"
  | "UNIT_LIST_CHANGED";

export type AppNotification = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  href: string | null;
  createdAt: string;
  read: boolean;
  org: OrgRef;
};

/**
 * One page of the bell, newest first. Core pages by 50 and hands a cursor for the
 * next page, or null on the last one (#345).
 */
export type NotificationPage = {
  items: AppNotification[];
  nextCursor: string | null;
};

/** Core marks at most this many notices read in one request (#345). */
export const NOTIFICATION_READ_BATCH = 50;

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

/**
 * What a resident is being asked for, across every building in scope.
 *
 * Grouped by *meaning* rather than by building: a resident thinks "what do I
 * have to vote on", not "what does building 2 want". Each record names its own
 * building, which is what makes one list across three of them readable.
 */
export type ResidentDashboard = {
  panel: "resident";
  activeMotions: MotionSummary[];
  topProposals: Proposal[];
  recentNotifications: AppNotification[];
};

/**
 * The administrative state of everything the viewer administers.
 *
 * Note what is missing: no turnout, no running tally, no list of who has voted.
 * An open vote's progress is not published to anyone, and an administrator is
 * not an exception — knowing that participation is low while a vote runs is
 * precisely the knowledge that would let someone lean on the people who have
 * not voted yet. What the administrator gets is the *administrative* state:
 * what exists, what is running, and what needs an action from them.
 */
export type AdminDashboard = {
  panel: "admin";
  /** Sealing failed. The tally is recomputable, so this is retryable. */
  sealFailedMotions: MotionSummary[];
  /** Past their closing time and still open — waiting to be sealed. */
  awaitingSeal: MotionSummary[];
  draftMotions: MotionSummary[];
  /** Published or open: raised and not yet decided. */
  inFlightMotions: MotionSummary[];
  /** What the buildings are pushing for, loudest first. */
  topProposals: Proposal[];
  actionLog: AdminActionLogEntry[];
  activeUnits: number;
  inactiveUnits: number;
  openProposals: number;
};

export type DashboardSummary = ResidentDashboard | AdminDashboard;

/**
 * One building's administrative state, counted rather than governed.
 *
 * The dashboard above is governance-shaped and Core serves none of it. This is
 * the part that can be assembled from what Core *does* serve — the building,
 * its memberships and its invitations — so it is a separate read with a
 * separate lifetime: it answers while the rest of the page is still waiting on
 * endpoints nobody has written.
 *
 * Every number here is a count of something an administrator can act on.
 * `vacantUnits` is the one they open the page for; `pendingInvites` is the
 * queue of people who were asked and have not accepted.
 */
export type EstateSummary = {
  org: OrgRef;
  address: string | null;
  /** When the building will be deleted, if a deletion is under way. */
  scheduledDeletionAt: string | null;
  units: number;
  occupiedUnits: number;
  vacantUnits: number;
  /** Distinct people holding a unit in force right now. */
  residents: number;
  /**
   * Distinct people holding at least one tenure of each kind.
   *
   * Counted by person and not by tenure, because "how many owners are there"
   * is a question about people: somebody who owns three units is one owner.
   *
   * The two overlap, so they do not sum to `residents` — owning 1A and renting
   * 2B makes one resident who is counted in both. Rare in a real building and
   * routine enough to be wrong about, which is why the screen labels them
   * rather than adding them up.
   */
  owners: number;
  tenants: number;
  pendingInvites: number;
};

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export type SearchResultType = "bylaw" | "motion" | "resident";

export type SearchResult = {
  id: string;
  org: OrgRef;
  type: SearchResultType;
  title: string;
  excerpt: string;
  href: string;
};

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

export type AdminActionLogEntry = {
  id: string;
  org: OrgRef;
  actor: string;
  action: string;
  createdAt: string;
};


/* ------------------------------------------------------------------ */
/* Chat (Ask Agora) — RAG lives on the backend, not wired in v1        */
/* ------------------------------------------------------------------ */

export type ChatCitation = {
  label: string;
  href: string;
};

export type ChatAnswer = {
  answer: string;
  citations: ChatCitation[];
  implemented: boolean;
};

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/**
 * The account as its own settings page sees it.
 *
 * Against Core this is assembled from the session rather than fetched: there is
 * no `/settings` endpoint and there does not need to be, because `GET /auth/me`
 * already answered every question on the page at sign-in — who the account is,
 * and what it may do where.
 *
 * `canEditProfile` is the honest part. Core serves no way to change a name,
 * an email or a password, so the form is not rendered against it; the demo
 * store does, and says so. A disabled field with no explanation reads as a
 * bug, and a working one that silently discards the change is worse.
 *
 * `authProvider` and `twoFactorEnabled` are nullable for the same reason:
 * `oauth_provider` and `totp_secret` are columns nothing serves, so against
 * Core the page says "not reported" instead of asserting "password" and "off".
 */
export type AccountSettings = {
  name: string | null;
  /** The stored parts `name` is built from. Null until someone fills them in. */
  firstName: string | null;
  lastName: string | null;
  email: string;
  authProvider: "password" | "oauth" | null;
  twoFactorEnabled: boolean | null;
  canEditProfile: boolean;
  /** Every building, with the units held and whether it is administered. */
  access: OrgMembership[];
};

