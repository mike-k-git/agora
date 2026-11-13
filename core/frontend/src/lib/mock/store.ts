/**
 * In-memory store standing in for the backend until it ships.
 *
 * Everything here runs server-side only (imported from Route Handlers and
 * Server Actions). Selectors take the viewer's identity and return the exact
 * API-facing shapes from `@/lib/api/types`, so components never see a record.
 *
 * State is stashed on globalThis so a dev-server hot reload does not wipe a
 * demo in progress. It resets on a real server restart, which is fine.
 */

import "server-only";

import { randomBytes } from "node:crypto";

import type {
  AccountSettings,
  AppNotification,
  NotificationPage,
  AuthIdentity,
  ClauseDetail,
  ClauseSummary,
  ClauseVersion,
  CreatedInvite,
  EstateSummary,
  ResidentAdded,
  CreateMotionInput,
  CreateProposalInput,
  CreateUnitInput,
  DashboardSummary,
  MotionAmendment,
  MotionDetail,
  MotionStatus,
  MotionSummary,
  OrgMembership,
  OrgRef,
  Panel,
  PendingAmendment,
  Proposal,
  Reaction,
  ResidentRole,
  SearchResult,
  UnitBallot,
  UnitDetail,
  UnitInvite,
  UnitMembership,
  UnitOccupant,
  UnitParticipation,
  UnitSummary,
  VoteChoice,
} from "@/lib/api/types";
import { ALL_BUILDINGS, canUsePanel, panelMemberships } from "@/lib/api/types";
import { selectScope } from "@/lib/auth/identity";
import { byBuildingThen, compareRecordNumber } from "@/lib/api/ordering";
import { can, denialMessage, roleOf, type Capability } from "@/lib/auth/permissions";
import type { ScopedViewer, Viewer } from "@/lib/auth/viewer";
import type { BallotCastBody, CoreBallotAnswer } from "@/lib/schemas/ballot";
import type { ProfilePatch } from "@/lib/schemas/settings";
import * as seed from "@/lib/mock/seed";
import { fill } from "@/lib/i18n";
import { en as t } from "@/lib/i18n/en";
import { routes } from "@/lib/routes";
import {
  hasMinimumVotingWindow,
  percentToRatio,
  ratioToPercent,
  type CoreMotion,
  type CoreMotionCreateBody,
  type CoreMotionPatchBody,
  type MotionScope,
} from "@/lib/schemas/motion-draft";
import { MIN_QUERY_LENGTH } from "@/lib/search";

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "ApiError";
  }
}

/**
 * Core refused the erasure itself, on a route that confirms a password. Also a 401,
 * but not a dead session. It does not say why: a wrong password and losing to another
 * erasure look the same.
 */
export class ErasureRefusedError extends ApiError {
  constructor(message: string) {
    super(401, message);
    this.name = "ErasureRefusedError";
  }
}

/* ------------------------------------------------------------------ */
/* Database handle                                                     */
/* ------------------------------------------------------------------ */

type Db = {
  organizations: seed.OrganizationRecord[];
  accounts: seed.AccountRecord[];
  memberships: seed.MembershipRecord[];
  units: seed.UnitRecord[];
  invites: seed.InviteRecord[];
  clauses: seed.ClauseRecord[];
  motions: seed.MotionRecord[];
  ballots: seed.BallotRecord[];
  proposals: seed.ProposalRecord[];
  reactions: seed.ReactionRecord[];
  notifications: seed.NotificationRecord[];
  readNotifications: Set<string>;
  adminLog: seed.AdminLogRecord[];
  organizationRequests: seed.OrganizationRequestRecord[];
  nextId: number;
};

function createDb(): Db {
  return {
    organizations: [...seed.organizations],
    accounts: [...seed.accounts],
    memberships: [...seed.memberships],
    units: [...seed.units],
    invites: [...seed.invites],
    clauses: [...seed.clauses],
    motions: [...seed.motions],
    ballots: [...seed.ballots],
    proposals: [...seed.proposals],
    reactions: [...seed.reactions],
    notifications: [...seed.notifications],
    readNotifications: new Set(seed.readNotifications),
    adminLog: [...seed.adminLog],
    organizationRequests: [],
    nextId: 1,
  };
}

const globalForDb = globalThis as unknown as { __agoraDb?: Db };
const db: Db = (globalForDb.__agoraDb ??= createDb());

function newId(prefix: string): string {
  return `${prefix}-${db.nextId++}-${Date.now().toString(36)}`;
}

/** How long an invitation stays claimable, matching Core's `INVITE_TTL_SECONDS`. */
const INVITE_TTL_MS = 604_800 * 1000;

/** One invitation, as the unit screen shows it. */
function toUnitInvite(invite: seed.InviteRecord): UnitInvite {
  return {
    inviteId: invite.id,
    email: invite.email,
    role: invite.role === "OWNER" ? "owner" : "tenant",
    expiresAt: invite.expiresAt,
  };
}

/** The building a record belongs to, in the shape summaries carry. */
function orgRef(orgId: string): OrgRef {
  const org = db.organizations.find((o) => o.id === orgId);
  return { id: orgId, name: org?.name ?? "" };
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/**
 * Every unit the account holds inside one specific building.
 *
 * Several is the normal case, not an edge one: owning a flat and renting
 * another in the same building is an ordinary arrangement, and each tenure
 * carries its own ballot. Returning one of them would silently disenfranchise
 * the other.
 */
function unitsOf(accountId: string, orgId: string): seed.UnitRecord[] {
  return db.units.filter(
    (u) =>
      u.organizationId === orgId &&
      (u.ownerAccountId === accountId || u.tenantAccountId === accountId),
  );
}

/**
 * The tenure that unit represents for this account.
 *
 * Tenancy wins when an account happens to hold both seats of one unit — an
 * owner living in their own flat is an owner, and the seed does not produce
 * that row, but the rule has to be written down rather than left to the order
 * of two conditions.
 */
function tenureOf(unit: seed.UnitRecord, accountId: string): UnitMembership {
  const unitRole = unit.tenantAccountId === accountId ? "TENANT" : "OWNER";

  return {
    // The demo store has no membership table of its own: a tenure is a seat in
    // a unit, so the seat is its identity. Core mints a real uuid here, and
    // nothing reads this value except as an opaque key.
    membershipId: `${unit.id}:${unitRole.toLowerCase()}`,
    unitId: unit.id,
    unit: unit.unitNumber,
    unitRole,
  };
}

function membershipsOf(account: seed.AccountRecord): OrgMembership[] {
  return db.memberships
    .filter((m) => m.accountId === account.id)
    .flatMap((membership) => {
      const org = db.organizations.find((o) => o.id === membership.organizationId);
      if (!org) return [];

      return [
        {
          orgId: org.id,
          orgName: org.name,
          orgAddress: org.address,
          isAdmin: membership.isAdmin,
          units: unitsOf(account.id, org.id).map((unit) =>
            tenureOf(unit, account.id),
          ),
        },
      ];
    });
  // Deliberately unsorted: membership order is join order, and the first one is
  // the building a session defaults to. Alphabetical ordering is a presentation
  // choice and belongs to the switcher, not here.
}

/**
 * Builds the session identity: the account, every membership, which panel the
 * viewer is acting in, and which building is active. Per-building facts are
 * stored once, inside `memberships` — the active building is named by id, not
 * copied out.
 *
 * The choice of panel and building is `selectScope`, shared with the Core
 * provider so that the same account resolves the same way whichever backend is
 * serving it. An account with no building gets a scopeless session from both:
 * it is a valid new account, and the welcome page is where it goes.
 */
export function buildIdentity(
  account: seed.AccountRecord,
  preferred: { panel?: Panel; activeOrgId?: string; activeUnitId?: string | null } = {},
): AuthIdentity {
  const memberships = membershipsOf(account);

  const { panel, activeOrgId, activeUnitId } = selectScope(memberships, preferred);
  if (activeOrgId === null && memberships.length > 0) {
    throw new ApiError(
      403,
      "This account is not assigned to a unit and administers no building.",
    );
  }

  return {
    userId: account.id,
    name: account.name,
    email: account.email,
    activeUnitId,
    panel,
    activeOrgId,
    memberships,
  };
}

/**
 * Who an administrative log entry names.
 *
 * The log records what a person did, so it needs something that identifies
 * them. `name` is null until Core serves one; the email is the only other
 * thing that does, and an entry attributed to nobody is worse than one
 * attributed to an address.
 */
function actorName(viewer: Viewer): string {
  return viewer.name ?? viewer.email;
}

/** Returns the identity for valid credentials, or null. */
export function authenticate(email: string, password: string): AuthIdentity | null {
  const account = findAccountByEmail(email);
  if (!account || account.password !== password) return null;
  return buildIdentity(account);
}

function findAccountByEmail(email: string): seed.AccountRecord | undefined {
  return db.accounts.find(
    (a) => a.email.toLowerCase() === email.trim().toLowerCase(),
  );
}

/**
 * Re-resolves the identity against a different building. Rejects buildings the
 * account is not a member of — the switcher is a client control, so the
 * membership check has to happen here.
 */
export function switchOrganization(
  identity: AuthIdentity,
  orgId: string,
): AuthIdentity {
  const account = db.accounts.find((a) => a.id === identity.userId);
  if (!account) throw new ApiError(404, "Account not found.");

  if (orgId !== ALL_BUILDINGS) {
    // Membership alone is not enough: the building also has to mean something
    // in the panel the viewer is standing in. Otherwise the admin panel could
    // be pointed at a building where the viewer is an ordinary resident.
    const inPanel = panelMemberships(membershipsOf(account), identity.panel).some(
      (m) => m.orgId === orgId,
    );
    if (!inPanel) {
      throw new ApiError(403, "That building is not available in this panel.");
    }
  }

  return buildIdentity(account, { panel: identity.panel, activeOrgId: orgId });
}

/**
 * Moves the session to the other panel, keeping the current building when it
 * exists on both sides — switching hats in the same building is the common
 * case, and losing your place while doing it is jarring.
 *
 * Memberships are rebuilt rather than carried over, so rights are re-read at
 * the moment of the switch.
 */
export function switchPanel(identity: AuthIdentity, panel: Panel): AuthIdentity {
  const account = db.accounts.find((a) => a.id === identity.userId);
  if (!account) throw new ApiError(404, "Account not found.");

  if (!canUsePanel(membershipsOf(account), panel)) {
    throw new ApiError(
      403,
      panel === "admin"
        ? "You do not administer any building."
        : "You are not assigned to a unit in any building.",
    );
  }

  return buildIdentity(account, {
    panel,
    activeOrgId: identity.activeOrgId ?? undefined,
    activeUnitId: identity.activeUnitId,
  });
}

/**
 * Moves the session to another unit of the building it is already in.
 *
 * Held units only, and the check is the store's own rather than a re-reading of
 * `selectScope`'s fallback: naming a unit somebody does not hold has to be a
 * refusal, not a silent landing somewhere else.
 */
/**
 * Re-reads the identity from the store, keeping the current scope.
 *
 * The store's mutations change `db` in place, so this is a genuine re-read: an
 * account added to a unit a moment ago comes back holding it.
 */
export function refreshAccess(identity: AuthIdentity): AuthIdentity {
  const account = db.accounts.find((a) => a.id === identity.userId);
  if (!account) throw new ApiError(404, "Account not found.");

  return buildIdentity(account, {
    panel: identity.panel,
    activeOrgId: identity.activeOrgId ?? undefined,
    activeUnitId: identity.activeUnitId,
  });
}

export function switchUnit(identity: AuthIdentity, unitId: string): AuthIdentity {
  const account = db.accounts.find((a) => a.id === identity.userId);
  if (!account) throw new ApiError(404, "Account not found.");

  const held = membershipsOf(account)
    .find((m) => m.orgId === identity.activeOrgId)
    ?.units.some((unit) => unit.unitId === unitId);

  if (!held) {
    throw new ApiError(403, "That unit is not one you hold here.");
  }

  return buildIdentity(account, {
    panel: identity.panel,
    activeOrgId: identity.activeOrgId ?? undefined,
    activeUnitId: unitId,
  });
}

/**
 * The single enforcement point for the capability matrix.
 *
 * It lives here, next to the data, rather than in the route layer: every path
 * that can change something goes through this module, so a new endpoint cannot
 * forget the check by forgetting a wrapper. Hiding a control on the client is
 * presentation; this is protection.
 */
function requireCan(viewer: Viewer, capability: Capability): void {
  if (!can(viewer.role, capability)) {
    throw new ApiError(403, denialMessage(capability));
  }
}

/**
 * The units the viewer can sign something with, in the active building.
 *
 * A tenure whose `unitId` is null is a real membership — it puts its holder in
 * the resident panel — but it names nothing that can hold a ballot, an
 * authorship or a reaction. It is dropped here, in one place, so that every
 * caller gets the same answer to "which units are mine to act with".
 */
function signingUnits(viewer: Viewer): UnitMembership[] {
  return viewer.units.filter((u) => u.unitId !== null);
}

/**
 * Resolves the one unit an action is taken with, and refuses rather than
 * guessing when there are several.
 *
 * Used by the surfaces where a unit is a byline rather than a vote — a proposal
 * and a reaction are attributed to a unit, and nothing in the model says which
 * of a person's two units authored an idea. Ballots do not come through here:
 * a vote names its unit explicitly, because holding two units means casting two
 * ballots.
 */
function requireSingleUnit(viewer: Viewer): string {
  const units = signingUnits(viewer);

  if (units.length === 0) {
    throw new ApiError(
      403,
      viewer.units.length === 0
        ? "Your account is not assigned to a unit yet."
        : "Your membership of this building does not name a unit, so there is nothing to act with here.",
    );
  }

  if (units.length > 1) {
    throw new ApiError(
      409,
      "You hold several units in this building. Which one this is from cannot be decided here.",
    );
  }

  return units[0].unitId as string;
}

/* ------------------------------------------------------------------ */
/* Motions                                                             */
/* ------------------------------------------------------------------ */

/**
 * Where each status sits in the two lists a resident sees.
 *
 * Typed as a full `Record` rather than a set of the interesting ones so that a
 * status added to `MotionStatus` cannot quietly land in "past" — the compiler
 * asks where it belongs.
 *
 *   unpublished  the administrator's workspace; hidden unless they can publish
 *   active       on the ballot or about to be
 *   past         decided, abandoned or failed
 */
const MOTION_SCOPE: Record<MotionStatus, "unpublished" | "active" | "past"> = {
  DRAFT: "unpublished",
  IN_PROGRESS: "unpublished",
  PUBLISHED: "active",
  OPEN: "active",
  SEAL_IN_PROGRESS: "past",
  CLOSED_YES: "past",
  CLOSED_NO: "past",
  CANCELLED_NO_QUORUM: "past",
  CANCELLED_BY_ADMIN: "past",
  SEAL_FAILED: "past",
};

/**
 * Drafts belong to whoever can publish them. Tying this to the capability
 * rather than to `isAdmin` means an administrator standing in the resident
 * panel sees the building exactly as their neighbours do — which is the point
 * of having panels at all.
 */
function canSeeDrafts(viewer: Viewer): boolean {
  return can(viewer.role, "motion:create");
}

/**
 * Opens a published motion once its window starts.
 *
 * A real deployment has a job that does this at `opensAt`; there is nothing to
 * run one here, so the transition happens the next time anyone looks. Without
 * it a motion raised through the form would stay `PUBLISHED` for ever — never
 * votable, never sealable — and the whole life cycle would only ever be visible
 * in hand-written demo data.
 *
 * Only this one edge is derived. Closing stays an explicit act, because it
 * writes a result and must be attributable to someone.
 */
function openIfDue(motion: seed.MotionRecord): seed.MotionRecord {
  if (motion.status === "PUBLISHED" && new Date(motion.opensAt).getTime() <= Date.now()) {
    motion.status = "OPEN";
  }
  return motion;
}

/** Every single-motion lookup goes through here so none of them misses it. */
function findMotion(motionId: string): seed.MotionRecord | undefined {
  const motion = db.motions.find((m) => m.id === motionId);
  return motion ? openIfDue(motion) : undefined;
}

/** The account entitled to cast this unit's ballot for this motion type. */
function eligibleAccountFor(
  unit: seed.UnitRecord,
  motionType: seed.MotionRecord["motionType"],
): string | null {
  if (unit.status !== "active") return null;
  if (motionType === "OWNER_VOTING") return unit.ownerAccountId;
  // Tenant vote: the tenant holds it, falling back to the owner when the unit
  // has no active tenant.
  return unit.tenantAccountId ?? unit.ownerAccountId;
}

/** Roster is always drawn from the motion's own building. */
function rosterFor(motion: seed.MotionRecord): seed.UnitRecord[] {
  return db.units.filter(
    (u) =>
      u.organizationId === motion.organizationId &&
      eligibleAccountFor(u, motion.motionType) !== null,
  );
}

/**
 * The viewer's own units that hold a ballot in this motion.
 *
 * Derived from the unit records rather than from `viewer.units`, because the
 * records carry a fact the identity does not: a tenant vote falls to the owner
 * when the unit has no tenant. Reading it from one place keeps "who may vote"
 * and "whose ballot is this" from being two rules that drift apart.
 *
 * Several units means several ballots. The list is what the caller iterates.
 */
function ballotUnitsFor(
  viewer: Viewer,
  motion: seed.MotionRecord,
): seed.UnitRecord[] {
  return rosterFor(motion).filter(
    (unit) => eligibleAccountFor(unit, motion.motionType) === viewer.userId,
  );
}

/**
 * The viewer's ballots in this motion, one per unit of theirs that votes in it.
 *
 * Order follows the roster, which is the seed's unit order — stable, and the
 * order the voting panel draws its groups in.
 */
function myBallotsFor(viewer: Viewer, motion: seed.MotionRecord): UnitBallot[] {
  return ballotUnitsFor(viewer, motion).map((unit) => ({
    unitId: unit.id,
    unit: unit.unitNumber,
    choice: latestBallot(motion.id, unit.id)?.choice ?? null,
  }));
}

/** Latest ballot wins — the ballot table is append-only. */
function latestBallot(motionId: string, unitId: string): seed.BallotRecord | undefined {
  return db.ballots
    .filter((b) => b.motionId === motionId && b.unitId === unitId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
}

function toMotionSummary(viewer: Viewer, motion: seed.MotionRecord): MotionSummary {
  // Eligibility and the ballots are the same question asked twice: a viewer is
  // eligible exactly when they hold a unit that votes here. Deriving one from
  // the other keeps a card that says "not eligible" from also offering a ballot.
  const ballots = myBallotsFor(viewer, motion);

  return {
    id: motion.id,
    org: orgRef(motion.organizationId),
    title: motion.title,
    motionType: motion.motionType,
    status: motion.status,
    quorumThreshold: motion.quorumThreshold,
    opensAt: motion.opensAt,
    closesAt: motion.closesAt,
    isEligible: ballots.length > 0,
    myBallots: ballots,
  };
}

function listMotionsIn(
  viewer: Viewer,
  scope: "active" | "past",
): MotionSummary[] {
  return db.motions
    .filter((m) => m.organizationId === viewer.orgId)
    .map(openIfDue)
    .filter((m) => {
      // An unpublished motion is the administrator's workspace, not a
      // decision yet, so it appears in neither list for anyone else.
      const where = MOTION_SCOPE[m.status];
      if (where === "unpublished") return canSeeDrafts(viewer);
      return where === scope;
    })
    .sort((a, b) =>
      scope === "active"
        ? a.closesAt.localeCompare(b.closesAt)
        : b.closesAt.localeCompare(a.closesAt),
    )
    .map((m) => toMotionSummary(viewer, m));
}

function getMotionIn(viewer: Viewer, motionId: string): MotionDetail {
  const motion = findMotion(motionId);
  // A motion in another building is "not found" rather than "forbidden": the
  // viewer has no business learning that the id exists.
  if (
    !motion ||
    motion.organizationId !== viewer.orgId ||
    (motion.status === "DRAFT" && !canSeeDrafts(viewer))
  ) {
    throw new ApiError(404, "Motion not found.");
  }

  // A motion that failed to seal still has a recomputable tally.
  const decision =
    motion.decision ??
    (motion.status === "SEAL_FAILED" ? recomputeTally(motion) : null);

  return {
    ...toMotionSummary(viewer, motion),
    description: motion.description,
    choiceMeaning: motion.choiceMeaning,
    publishedAt: motion.publishedAt,
    amendment: toAmendmentView(motion.amendment),
    attachment: motion.attachment,
    cancellationReason: motion.cancellationReason,
    decision,
  };
}

/**
 * Fills the stored amendment out with the wording it would replace, so the page
 * can put the two side by side without a second request.
 *
 * A clause that has gone missing collapses the amendment to null rather than
 * throwing: the motion and its result are still a true record of what happened,
 * and refusing to render the whole page over a dangling reference helps nobody.
 */
function toAmendmentView(
  amendment: seed.MotionAmendmentRecord | null,
): MotionAmendment | null {
  if (!amendment) return null;

  if (amendment.kind === "new") {
    return {
      kind: "new",
      clauseNumber: amendment.clauseNumber,
      title: amendment.title,
      proposedText: amendment.proposedText,
    };
  }

  const clause = db.clauses.find((c) => c.id === amendment.clauseId);
  if (!clause) return null;

  return amendment.kind === "repeal"
    ? {
        kind: "repeal",
        clauseId: clause.id,
        clauseNumber: clause.clauseNumber,
        currentText: clause.text,
      }
    : {
        kind: "amend",
        clauseId: clause.id,
        clauseNumber: clause.clauseNumber,
        currentText: clause.text,
        proposedText: amendment.proposedText,
      };
}

function recomputeTally(motion: seed.MotionRecord): seed.DecisionRecord {
  const roster = rosterFor(motion);
  const totals = { YES: 0, NO: 0, ABSTAIN: 0 };
  let participated = 0;

  for (const unit of roster) {
    const ballot = latestBallot(motion.id, unit.id);
    if (!ballot) continue;
    totals[ballot.choice] += unit.weight;
    participated += unit.weight;
  }

  const totalEligibleWeight = roster.reduce((sum, u) => sum + u.weight, 0);
  return {
    yesWeight: totals.YES,
    noWeight: totals.NO,
    abstainWeight: totals.ABSTAIN,
    totalEligibleWeight,
    participatedWeight: participated,
    quorumMet:
      totalEligibleWeight > 0 &&
      (participated / totalEligibleWeight) * 100 >= motion.quorumThreshold,
    sealedAt: new Date().toISOString(),
    anchoredTx: null,
  };
}

function requireBallotUnit(viewer: Viewer, motionId: string, unitId: string): void {
  requireCan(viewer, "motion:vote");
  const motion = findMotion(motionId);
  if (!motion || motion.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Motion not found.");
  }
  if (motion.status !== "OPEN") throw new ApiError(409, "Voting is not open for this motion.");

  const eligible = ballotUnitsFor(viewer, motion);
  if (eligible.length === 0) {
    throw new ApiError(403, "Your unit is not eligible to vote on this motion.");
  }
  if (!eligible.some((unit) => unit.id === unitId)) {
    throw new ApiError(403, "That unit does not hold a ballot in this motion.");
  }
}

/**
 * Casts one ballot, for one unit.
 *
 * The unit is named by the caller rather than derived from the session, because
 * a person holding two units in this building has two ballots and the server
 * cannot know which one this click is. Naming it is safe because it is checked:
 * only a unit on this motion's roster that the caller personally votes for is
 * accepted, so a request cannot vote as somebody else's flat.
 *
 * Refusing an unknown unit with `403` rather than `404` is deliberate — the
 * unit may well exist, and saying which is the case would answer a question
 * about the building that the caller has no standing to ask.
 */
function castVoteIn(
  viewer: Viewer,
  motionId: string,
  choice: VoteChoice,
  unitId: string,
): MotionDetail {
  requireBallotUnit(viewer, motionId, unitId);

  // Append-only: changing a vote inserts a new row rather than updating.
  db.ballots.push({
    id: newId("b"),
    motionId,
    unitId,
    choice,
    createdAt: new Date().toISOString(),
  });

  return getMotionIn(viewer, motionId);
}

function createMotionIn(
  viewer: Viewer,
  input: CreateMotionInput,
  publish: boolean,
): MotionSummary {
  requireCan(viewer, "motion:create");
  if (input.amendment) requireCan(viewer, "bylaw:propose");

  // A motion may only touch a clause of its own building, and only one that is
  // still in force. Amending a superseded version would fork the chain.
  if (input.amendment && input.amendment.kind !== "new") {
    const targetId = input.amendment.clauseId;
    const clause = db.clauses.find((c) => c.id === targetId);
    if (!clause || clause.organizationId !== viewer.orgId) {
      throw new ApiError(404, "Clause not found.");
    }
    if (clause.status !== "active") {
      throw new ApiError(409, "That clause is no longer in force.");
    }
  }

  const now = new Date().toISOString();
  const motion: seed.MotionRecord = {
    id: newId("m"),
    organizationId: viewer.orgId,
    title: input.title,
    description: input.description,
    choiceMeaning: {
      yes: "The motion is adopted as described above.",
      no: "The motion is rejected and nothing changes.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: input.motionType,
    status: publish ? "PUBLISHED" : "DRAFT",
    quorumThreshold: input.quorumThreshold,
    publishedAt: publish ? now : null,
    opensAt: input.opensAt,
    closesAt: input.closesAt,
    amendment: input.amendment,
    attachment: null,
    cancellationReason: null,
    decision: null,
  };
  db.motions.push(motion);

  if (publish) {
    db.notifications.unshift({
      id: newId("n"),
      organizationId: viewer.orgId,
      recipientUnitId: null,
      type: "MOTION_PUBLISHED",
      title: `New motion published: ${input.title}`,
      body: "Review the motion before voting opens.",
      href: routes.motion(motion.id),
      createdAt: now,
    });
    db.adminLog.unshift({
      id: newId("l"),
      organizationId: viewer.orgId,
      actor: actorName(viewer),
      action: `Published motion “${input.title}”`,
      createdAt: now,
    });
  }

  return toMotionSummary(viewer, motion);
}

function cancelMotionIn(
  viewer: Viewer,
  motionId: string,
  reason: string,
): MotionDetail {
  requireCan(viewer, "motion:cancel");
  const motion = findMotion(motionId);
  if (!motion || motion.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Motion not found.");
  }
  if (motion.status !== "PUBLISHED" && motion.status !== "OPEN") {
    throw new ApiError(409, "Only a published or open motion can be cancelled.");
  }

  motion.status = "CANCELLED_BY_ADMIN";
  motion.cancellationReason = reason;

  const now = new Date().toISOString();
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: viewer.orgId,
    actor: actorName(viewer),
    action: `Cancelled motion “${motion.title}”`,
    createdAt: now,
  });

  return getMotionIn(viewer, motionId);
}

/**
 * Records the result of a motion whose voting window is over.
 *
 * One function covers both ways a motion arrives here — an open vote that has
 * run its course, and one whose earlier seal failed — because the work is
 * identical either way. Nothing is carried forward from the failed attempt: the
 * tally is recomputed from the ballot journal, which is append-only, so the
 * answer cannot depend on how many times this has been tried.
 *
 * There is no scheduler in this demo, so closing is an explicit act. With a
 * backend it becomes a job that runs at `closesAt` and calls exactly this.
 */
function sealMotionIn(viewer: Viewer, motionId: string): MotionDetail {
  requireCan(viewer, "motion:seal");
  const motion = findMotion(motionId);
  if (!motion || motion.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Motion not found.");
  }

  const retrying = motion.status === "SEAL_FAILED";
  if (!retrying) {
    if (motion.status !== "OPEN") {
      throw new ApiError(409, "Only an open or failed motion can be sealed.");
    }
    // Sealing early would cut off units that still have the right to vote.
    if (new Date(motion.closesAt).getTime() > Date.now()) {
      throw new ApiError(409, "Voting is still open on this motion.");
    }
  }

  const tally = recomputeTally(motion);
  tally.anchoredTx = `0x${Math.random().toString(16).slice(2, 6)}…${Math.random().toString(16).slice(2, 6)}`;
  motion.decision = tally;
  // A vote that missed quorum was not rejected — it did not happen, and the
  // record has to say so. Only a quorate vote can produce a yes or a no.
  motion.status = !tally.quorumMet
    ? "CANCELLED_NO_QUORUM"
    : tally.yesWeight > tally.noWeight
      ? "CLOSED_YES"
      : "CLOSED_NO";

  // Sealing is the only moment the rulebook changes, and only on a yes.
  if (motion.status === "CLOSED_YES") applyAmendment(motion);

  const now = new Date().toISOString();
  db.notifications.unshift({
    id: newId("n"),
    organizationId: viewer.orgId,
    recipientUnitId: null,
    type: "MOTION_RESULT",
    title: `Result: ${motion.title}`,
    body: `Sealed with ${tally.yesWeight} of ${tally.participatedWeight} participating weights in favour.`,
    href: routes.motion(motion.id),
    createdAt: now,
  });
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: viewer.orgId,
    actor: actorName(viewer),
    action: `${retrying ? "Re-sealed" : "Sealed"} motion “${motion.title}”`,
    createdAt: now,
  });

  return getMotionIn(viewer, motionId);
}

/* ------------------------------------------------------------------ */
/* Bylaws                                                              */
/* ------------------------------------------------------------------ */

/**
 * Writes a passed motion into the rulebook.
 *
 * Nothing is edited in place. An amendment adds a new clause row pointing back
 * at the one it replaces, and the old row becomes `superseded` — so the text
 * that was voted on in 2024 is still readable in 2027, next to the motion that
 * replaced it. A repeal marks the clause `repealed` and names the motion that
 * struck it out. Either way the chain only ever grows.
 */
function applyAmendment(motion: seed.MotionRecord): void {
  const amendment = motion.amendment;
  if (!amendment) return;

  const now = new Date().toISOString();

  if (amendment.kind === "new") {
    db.clauses.push({
      id: newId("c"),
      organizationId: motion.organizationId,
      clauseNumber: amendment.clauseNumber,
      title: amendment.title,
      text: amendment.proposedText,
      status: "active",
      amendsClauseId: null,
      createdByMotionId: motion.id,
      repealedByMotionId: null,
      createdAt: now,
    });
    return;
  }

  const clause = db.clauses.find((c) => c.id === amendment.clauseId);
  // The clause may have been superseded by another motion that sealed first.
  // Its own vote still stands as a record; it simply no longer applies.
  if (!clause || clause.status !== "active") return;

  if (amendment.kind === "repeal") {
    clause.status = "repealed";
    clause.repealedByMotionId = motion.id;
    return;
  }

  clause.status = "superseded";
  db.clauses.push({
    id: newId("c"),
    organizationId: clause.organizationId,
    clauseNumber: clause.clauseNumber,
    title: clause.title,
    text: amendment.proposedText,
    status: "active",
    amendsClauseId: clause.id,
    createdByMotionId: motion.id,
    repealedByMotionId: null,
    createdAt: now,
  });
}

/**
 * The change hanging over a clause, if a motion has raised one and the building
 * has not decided yet.
 *
 * Drafts are excluded on purpose. An administrator's unpublished draft is not
 * something the building has been told about, and showing it on the rulebook
 * would announce it before it was announced.
 */
function pendingAmendmentFor(clauseId: string): PendingAmendment | null {
  // Two motions may target the same clause. The one closing first is the one
  // that would change it first, and whichever loses is applied against a clause
  // that is no longer active and quietly does nothing (see `applyAmendment`).
  // Picking by closing time rather than by array order keeps the answer stable.
  const motion = db.motions
    .filter(
      (m) =>
        MOTION_SCOPE[m.status] === "active" &&
        m.amendment !== null &&
        m.amendment.kind !== "new" &&
        m.amendment.clauseId === clauseId,
    )
    .sort((a, b) => a.closesAt.localeCompare(b.closesAt))
    .at(0);
  if (!motion || !motion.amendment || motion.amendment.kind === "new") return null;

  return {
    motionId: motion.id,
    motionTitle: motion.title,
    kind: motion.amendment.kind,
    proposedText:
      motion.amendment.kind === "amend" ? motion.amendment.proposedText : "",
    effectiveAt: motion.closesAt,
    motionStatus: motion.status,
  };
}

function motionRef(motionId: string | null): { id: string; title: string } | null {
  if (!motionId) return null;
  const motion = findMotion(motionId);
  return motion ? { id: motion.id, title: motion.title } : null;
}

function toClauseSummary(clause: seed.ClauseRecord): ClauseSummary {
  return {
    id: clause.id,
    org: orgRef(clause.organizationId),
    clauseNumber: clause.clauseNumber,
    title: clause.title,
    text: clause.text,
    status: clause.status,
    lastAmendedAt: clause.createdByMotionId ? clause.createdAt : null,
    sourceMotion: motionRef(clause.createdByMotionId ?? clause.repealedByMotionId),
    pendingAmendment: pendingAmendmentFor(clause.id),
  };
}

function listClausesIn(
  viewer: Viewer,
  includeRepealed: boolean,
): ClauseSummary[] {
  return db.clauses
    .filter((c) => c.organizationId === viewer.orgId)
    .filter((c) => c.status === "active" || (includeRepealed && c.status === "repealed"))
    .sort((a, b) => compareRecordNumber(a.clauseNumber, b.clauseNumber))
    .map(toClauseSummary);
}

function getClauseIn(viewer: Viewer, clauseId: string): ClauseDetail {
  const clause = db.clauses.find((c) => c.id === clauseId);
  if (!clause || clause.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Clause not found.");
  }

  // Walk the amendment chain back to the original, then reverse to oldest-first.
  const chain: seed.ClauseRecord[] = [clause];
  let cursor = clause;
  while (cursor.amendsClauseId) {
    const previous = db.clauses.find((c) => c.id === cursor.amendsClauseId);
    if (!previous) break;
    chain.push(previous);
    cursor = previous;
  }
  chain.reverse();

  const history: ClauseVersion[] = chain.map((version) => {
    const source = motionRef(version.createdByMotionId);
    const sourceMotionRecord = version.createdByMotionId
      ? db.motions.find((m) => m.id === version.createdByMotionId)
      : undefined;
    return {
      id: version.id,
      text: version.text,
      status: version.status,
      sealedAt: sourceMotionRecord?.decision?.sealedAt ?? version.createdAt,
      sourceMotion: source,
    };
  });

  return { ...toClauseSummary(clause), history };
}

/* ------------------------------------------------------------------ */
/* Proposals                                                           */
/* ------------------------------------------------------------------ */

function toProposal(viewer: Viewer, record: seed.ProposalRecord): Proposal {
  const forProposal = db.reactions.filter((r) => r.proposalId === record.id);
  const unit = db.units.find((u) => u.id === record.submittedByUnitId);
  return {
    id: record.id,
    org: orgRef(record.organizationId),
    title: record.title,
    body: record.body,
    status: record.status,
    submittedByUnit: unit?.unitNumber ?? "—",
    createdAt: record.createdAt,
    upCount: forProposal.filter((r) => r.reaction === "up").length,
    downCount: forProposal.filter((r) => r.reaction === "down").length,
    // A reaction belongs to a unit, so someone holding two of them could hold
    // two reactions to the same proposal. Whichever is found first is shown as
    // theirs; `reactToProposalIn` refuses the ambiguous case outright, so the
    // second one cannot come from this app.
    myReaction:
      forProposal.find((r) =>
        viewer.units.some((u) => u.unitId === r.unitId),
      )?.reaction ?? null,
    archiveReason: record.archiveReason,
    archivedAt: record.archivedAt,
  };
}

function netScore(p: Proposal): number {
  return p.upCount - p.downCount;
}

function listProposalsIn(
  viewer: Viewer,
  status: "open" | "archived",
): Proposal[] {
  const list = db.proposals
    .filter((p) => p.organizationId === viewer.orgId && p.status === status)
    .map((p) => toProposal(viewer, p));

  return status === "open"
    ? list.sort((a, b) => netScore(b) - netScore(a))
    : list.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
}

function getProposalIn(viewer: Viewer, proposalId: string): Proposal {
  const record = db.proposals.find((p) => p.id === proposalId);
  if (!record || record.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Proposal not found.");
  }
  return toProposal(viewer, record);
}

function createProposalIn(
  viewer: Viewer,
  input: CreateProposalInput,
): Proposal {
  requireCan(viewer, "proposal:create");
  const unitId = requireSingleUnit(viewer);
  const record: seed.ProposalRecord = {
    id: newId("p"),
    organizationId: viewer.orgId,
    title: input.title,
    body: input.body,
    status: "open",
    submittedByUnitId: unitId,
    createdAt: new Date().toISOString(),
    archiveReason: null,
    archivedAt: null,
  };
  db.proposals.push(record);
  return toProposal(viewer, record);
}

/** `reaction: null` clears the unit's reaction. One reaction per unit. */
function reactToProposalIn(
  viewer: Viewer,
  proposalId: string,
  reaction: Reaction | null,
): Proposal {
  requireCan(viewer, "proposal:react");
  const unitId = requireSingleUnit(viewer);
  const record = db.proposals.find((p) => p.id === proposalId);
  if (!record || record.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Proposal not found.");
  }
  if (record.status !== "open") {
    throw new ApiError(409, "Archived proposals cannot be reacted to.");
  }

  db.reactions = db.reactions.filter(
    (r) => !(r.proposalId === proposalId && r.unitId === unitId),
  );
  if (reaction) db.reactions.push({ proposalId, unitId, reaction });

  return toProposal(viewer, record);
}

function archiveProposalIn(
  viewer: Viewer,
  proposalId: string,
  reason: string,
): Proposal {
  requireCan(viewer, "proposal:archive");
  const record = db.proposals.find((p) => p.id === proposalId);
  if (!record || record.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Proposal not found.");
  }
  if (record.status !== "open") throw new ApiError(409, "Proposal is already archived.");

  const now = new Date().toISOString();
  record.status = "archived";
  record.archiveReason = reason;
  record.archivedAt = now;

  db.notifications.unshift({
    id: newId("n"),
    organizationId: viewer.orgId,
    recipientUnitId: null,
    type: "PROPOSAL_ARCHIVED",
    title: `Proposal archived: ${record.title}`,
    body: reason,
    href: routes.proposal(record.id),
    createdAt: now,
  });
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: viewer.orgId,
    actor: actorName(viewer),
    action: `Archived proposal “${record.title}”`,
    createdAt: now,
  });

  return toProposal(viewer, record);
}

/* ------------------------------------------------------------------ */
/* Residents                                                           */
/* ------------------------------------------------------------------ */

function nameOf(accountId: string | null): string | null {
  if (!accountId) return null;
  return db.accounts.find((a) => a.id === accountId)?.name ?? null;
}

/**
 * Who holds this unit right now.
 *
 * The demo has two seats per unit and Core does not, so this list is at most
 * two long here and can be longer against a real backend. The identity of a
 * tenure is the seat, matching `tenureOf` — the same string the session carries
 * as `membershipId`, so ending one from this screen names the same thing the
 * session does.
 */
function occupantsOf(unit: seed.UnitRecord): UnitOccupant[] {
  const seats: { accountId: string | null; role: ResidentRole }[] = [
    { accountId: unit.ownerAccountId, role: "owner" },
    { accountId: unit.tenantAccountId, role: "tenant" },
  ];

  return seats.flatMap(({ accountId, role }) =>
    accountId
      ? [
          {
            membershipId: `${unit.id}:${role}`,
            email: db.accounts.find((a) => a.id === accountId)?.email ?? null,
            role,
            since: null,
          },
        ]
      : [],
  );
}

function toUnitSummary(unit: seed.UnitRecord): UnitSummary {
  return {
    id: unit.id,
    org: orgRef(unit.organizationId),
    unitNumber: unit.unitNumber,
    ownerName: nameOf(unit.ownerAccountId),
    tenantName: nameOf(unit.tenantAccountId),
    status: unit.status,
    votingWeight: unit.weight,
  };
}

/**
 * The directory is an administrative surface: it lists who owns and rents every
 * unit, which is more than a neighbour needs in order to take part in
 * governance. Residents reach the same building through motions and proposals,
 * where units appear only as the source of a ballot or an idea.
 */
function listUnitsIn(viewer: Viewer): UnitSummary[] {
  requireCan(viewer, "resident:view");
  return db.units
    .filter((u) => u.organizationId === viewer.orgId)
    .sort((a, b) => compareRecordNumber(a.unitNumber, b.unitNumber))
    .map(toUnitSummary);
}

function getUnitIn(viewer: Viewer, unitId: string): UnitDetail {
  requireCan(viewer, "resident:view");
  const unit = db.units.find((u) => u.id === unitId);
  if (!unit || unit.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Unit not found.");
  }

  // Any of the viewer's own units, not one designated primary unit: a person
  // holding two flats sees the private column of each.
  const isOwnUnit = viewer.units.some((u) => u.unitId === unit.id);

  // Only motions that are no longer open: revealing that a unit has already
  // voted in a live vote would leak information the roster does not publish.
  const participation: UnitParticipation[] = db.motions
    .filter((m) => m.organizationId === viewer.orgId)
    .filter((m) => MOTION_SCOPE[m.status] === "past")
    .filter((m) => rosterFor(m).some((u) => u.id === unit.id))
    .sort((a, b) => b.closesAt.localeCompare(a.closesAt))
    .map((motion) => {
      const ballot = latestBallot(motion.id, unit.id);
      return {
        motionId: motion.id,
        motionTitle: motion.title,
        sealedAt: motion.decision?.sealedAt ?? null,
        participated: Boolean(ballot),
        // A unit's actual choice is private to that unit (I2).
        ownChoice: isOwnUnit ? (ballot?.choice ?? null) : null,
      };
    });

  return {
    ...toUnitSummary(unit),
    isOwnUnit,
    participation,
    occupants: occupantsOf(unit),
    pendingInvites: db.invites
      .filter((invite) => invite.unitId === unit.id && invite.status === "PENDING")
      .map(toUnitInvite),
  };
}

/**
 * Adds a unit to a building.
 *
 * A unit arrives empty, and in this model a unit without an owner is inactive:
 * it takes part in no vote until somebody is assigned to it. That is the same
 * rule `assignResidentIn` applies from the other direction, not a special case
 * for new units.
 *
 * Its weight is `0` because nothing has given it a share. The quotas of a
 * building already add up to 100 and there is no endpoint anywhere — here or on
 * Core, which has no weight column at all — that reallocates them. `0` is what
 * "no share has been allocated" means in a model where shares are numbers; it
 * is not a claim that this unit was denied one.
 */
function createUnitIn(viewer: Viewer, input: CreateUnitInput): UnitSummary {
  requireCan(viewer, "unit:create");

  const number = input.number.trim();
  const duplicate = db.units.some(
    (u) => u.organizationId === viewer.orgId && u.unitNumber === number,
  );
  if (duplicate) {
    throw new ApiError(
      409,
      "A unit with this number already exists in the organization.",
    );
  }

  const unit: seed.UnitRecord = {
    id: newId("u"),
    organizationId: viewer.orgId,
    unitNumber: number,
    ownerAccountId: null,
    tenantAccountId: null,
    status: "inactive",
    weight: 0,
  };
  db.units.push(unit);

  recordUnitChange(viewer, unit, `Added unit ${unit.unitNumber}`);
  return toUnitSummary(unit);
}

/**
 * Removes a unit, refusing in the same place and with the same words as Core: a
 * unit that any tenure or invitation ever named cannot go. Seats and ballots
 * stand in for the membership rows this store does not keep.
 */
function deleteUnitIn(viewer: Viewer, unitId: string): void {
  requireCan(viewer, "unit:delete");

  const index = db.units.findIndex(
    (u) => u.id === unitId && u.organizationId === viewer.orgId,
  );
  if (index === -1) throw new ApiError(404, "The unit was not found.");

  const unit = db.units[index];
  const referenced =
    occupantsOf(unit).length > 0 ||
    db.invites.some((invite) => invite.unitId === unitId) ||
    db.ballots.some((ballot) => ballot.unitId === unitId);
  if (referenced) {
    throw new ApiError(
      409,
      "The unit cannot be deleted because it is referenced by memberships or invites.",
    );
  }

  db.units.splice(index, 1);
  recordUnitChange(viewer, unit, `Removed unit ${unit.unitNumber}`);
}

/**
 * Invites somebody to a unit, and withdraws an invitation.
 *
 * Assignment used to happen here directly, against the demo's fixed cast of
 * accounts. It does not any more, and not because the demo cannot: it is
 * because Core cannot. `POST /organizations/{id}/memberships` needs a `userId`
 * that nothing in the API will hand out, so an invitation is the only way an
 * administrator can add anyone — and the demo is a second implementation of the
 * same rules, not a nicer version of them.
 *
 * It is also the truer model. Somebody joining a building accepts; they are not
 * placed in it by another person's click.
 */
/**
 * Adds somebody to a unit, taking the same fork as the Core path.
 *
 * The building either already knows the address or does not, and only the
 * second case needs an invitation. Against Core the difference is whether the
 * membership list can produce a `userId`; here it is whether an account holds a
 * membership of this organization. Both answer the same question — has this
 * person ever been part of this building — so the two implementations agree on
 * which of the two things an administrator's click did.
 */
function addResidentIn(
  viewer: Viewer,
  unitId: string,
  input: { email: string; role: ResidentRole },
): ResidentAdded {
  requireCan(viewer, "resident:assign");

  const unit = db.units.find((u) => u.id === unitId);
  if (!unit || unit.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Unit not found.");
  }

  const email = input.email.trim().toLowerCase();
  const account = db.accounts.find((a) => a.email.toLowerCase() === email);
  const known =
    account &&
    db.memberships.some(
      (m) => m.accountId === account.id && m.organizationId === viewer.orgId,
    );

  if (account && known) {
    return { outcome: "assigned", occupant: seatIn(unit, account, input.role) };
  }

  return { outcome: "invited", ...createInviteIn(viewer, unit, email, input.role) };
}

/**
 * Seats a known account, which is what a direct assignment is here.
 *
 * The refusals are the ones Core answers for `POST /memberships`: holding the
 * seat already, and the seat being taken by somebody else.
 */
function seatIn(
  unit: seed.UnitRecord,
  account: seed.AccountRecord,
  role: ResidentRole,
): UnitOccupant {
  const type = role === "owner" ? "OWNER" : "TENANT";
  const seat = type === "OWNER" ? unit.ownerAccountId : unit.tenantAccountId;

  if (seat === account.id) {
    throw new ApiError(409, "You already hold an active membership for this unit.");
  }
  if (seat) {
    throw new ApiError(409, `Unit ${unit.unitNumber} already has a ${role}.`);
  }

  if (type === "OWNER") {
    unit.ownerAccountId = account.id;
    // An owned unit takes part again: no owner, no vote.
    unit.status = "active";
  } else {
    unit.tenantAccountId = account.id;
  }

  recordUnitChange(
    { orgId: unit.organizationId } as Viewer,
    unit,
    `Added ${account.email} as ${role} of unit ${unit.unitNumber}`,
  );

  return {
    membershipId: `${unit.id}:${role}`,
    email: account.email,
    role,
    since: new Date().toISOString(),
  };
}

function createInviteIn(
  viewer: Viewer,
  unit: seed.UnitRecord,
  email: string,
  role: ResidentRole,
): CreatedInvite {

  // Core holds a partial unique index on (organization, email) over pending
  // invites, so a second one is a 409 there. Refusing here as well keeps the
  // two implementations from disagreeing about what an administrator may do.
  const pending = db.invites.find(
    (invite) =>
      invite.organizationId === viewer.orgId &&
      invite.email === email &&
      invite.status === "PENDING",
  );
  if (pending) {
    const blocking = db.units.find((u) => u.id === pending.unitId);
    throw new ApiError(
      409,
      fill(t.units.invitePendingElsewhere, {
        email,
        unit: blocking?.unitNumber ?? t.common.notAvailable,
      }),
    );
  }

  const record: seed.InviteRecord = {
    id: newId("i"),
    organizationId: viewer.orgId,
    unitId: unit.id,
    email,
    role: role === "owner" ? "OWNER" : "TENANT",
    status: "PENDING",
    token: randomBytes(32).toString("base64url"),
    expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
    createdAt: new Date().toISOString(),
  };
  db.invites.push(record);

  recordUnitChange(
    viewer,
    unit,
    `Invited ${email} as ${role} of unit ${unit.unitNumber}`,
  );

  return { invite: toUnitInvite(record), claimToken: record.token };
}

function revokeInviteIn(viewer: Viewer, unitId: string, inviteId: string): UnitDetail {
  requireCan(viewer, "resident:assign");

  const invite = db.invites.find(
    (candidate) => candidate.id === inviteId && candidate.unitId === unitId,
  );
  if (!invite || invite.organizationId !== viewer.orgId) {
    throw new ApiError(404, "The invite was not found.");
  }
  if (invite.status === "CLAIMED") {
    throw new ApiError(409, "A claimed invite cannot be revoked.");
  }

  invite.status = "REVOKED";
  return getUnitIn(viewer, unitId);
}

/**
 * Accepts an invitation, which is how an account gains its first building.
 *
 * The token is the whole credential and the invited address is not checked
 * against the person claiming it — that is Core's behaviour (`claimInvite` in
 * `core/backend/src/modules/invitations/repository.ts` looks the invite up by
 * token hash and nothing else), and the demo mirrors it rather than being
 * quietly stricter. It is also why the screen that hands out the link calls it
 * a credential.
 *
 * One divergence, and it is structural: a unit here has one owner seat and one
 * tenant seat, while upstream a unit can hold several memberships of a role. A
 * claim onto a seat somebody else holds is refused rather than silently
 * replacing them.
 */
function claimInviteIn(identity: AuthIdentity, token: string): AuthIdentity {
  const account = db.accounts.find((a) => a.id === identity.userId);
  if (!account) throw new ApiError(404, "Account not found.");

  const invite = db.invites.find((candidate) => candidate.token === token);
  if (!invite) throw new ApiError(400, "The claim token is invalid.");

  if (invite.status !== "PENDING" || Date.parse(invite.expiresAt) <= Date.now()) {
    throw new ApiError(409, "The invite is no longer claimable.");
  }

  const unit = db.units.find((u) => u.id === invite.unitId);
  if (!unit) throw new ApiError(404, "The unit was not found.");

  const seat = invite.role === "OWNER" ? unit.ownerAccountId : unit.tenantAccountId;
  if (seat === account.id) {
    throw new ApiError(409, "You already hold an active membership for this unit.");
  }
  if (seat) {
    throw new ApiError(
      409,
      `Unit ${unit.unitNumber} already has a ${invite.role.toLowerCase()}.`,
    );
  }

  if (invite.role === "OWNER") {
    unit.ownerAccountId = account.id;
    // An owned unit takes part again: no owner, no vote.
    unit.status = "active";
  } else {
    unit.tenantAccountId = account.id;
  }

  invite.status = "CLAIMED";

  // Being placed in a unit is what makes someone part of the building.
  if (
    !db.memberships.some(
      (m) => m.accountId === account.id && m.organizationId === unit.organizationId,
    )
  ) {
    db.memberships.push({
      accountId: account.id,
      organizationId: unit.organizationId,
      isAdmin: false,
    });
  }

  db.notifications.unshift({
    id: newId("n"),
    organizationId: unit.organizationId,
    recipientUnitId: null,
    type: "UNIT_LIST_CHANGED",
    title: `Unit ${unit.unitNumber} was updated`,
    body: "The register of owners and tenants has changed.",
    href: routes.units,
    createdAt: new Date().toISOString(),
  });
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: unit.organizationId,
    actor: account.name,
    action: `Accepted an invitation as ${invite.role.toLowerCase()} of unit ${unit.unitNumber}`,
    createdAt: new Date().toISOString(),
  });

  // The session is rebuilt rather than patched: this may be the moment a whole
  // building appears, and with it a panel the account could not use before.
  return buildIdentity(account, {
    panel: identity.panel,
    activeOrgId: identity.activeOrgId ?? undefined,
  });
}

/**
 * Takes a person out of a unit.
 *
 * A unit is active exactly when it has an owner. That is what "inactive" means
 * in this model — a flat between sales — so the status follows the assignment
 * rather than being a separate switch someone has to remember to flip.
 */
function endMembershipIn(
  viewer: Viewer,
  unitId: string,
  membershipId: string,
): UnitDetail {
  requireCan(viewer, "resident:remove");

  const unit = db.units.find((u) => u.id === unitId);
  if (!unit || unit.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Unit not found.");
  }

  // The tenure is named, not the seat: a unit can hold more than one of a role
  // upstream, so "remove the owner" is not a question with one answer.
  const occupant = occupantsOf(unit).find((o) => o.membershipId === membershipId);
  if (!occupant) {
    throw new ApiError(404, "The membership was not found.");
  }

  const role = occupant.role;
  const removedId = role === "owner" ? unit.ownerAccountId : unit.tenantAccountId;
  if (!removedId) {
    throw new ApiError(404, "The membership was not found.");
  }
  const removedName = nameOf(removedId) ?? "Someone";

  if (role === "owner") {
    unit.ownerAccountId = null;
    // No owner, no vote: an ownerless unit takes no part until it is sold.
    unit.status = "inactive";
  } else {
    unit.tenantAccountId = null;
  }

  // Membership goes with the last unit they held here. Their ballots stay —
  // those record a unit, not a person, which is what makes the register
  // survivable when people move out.
  const stillHere = db.units.some(
    (u) =>
      u.organizationId === unit.organizationId &&
      (u.ownerAccountId === removedId || u.tenantAccountId === removedId),
  );
  const isAdminHere = db.memberships.some(
    (m) =>
      m.accountId === removedId &&
      m.organizationId === unit.organizationId &&
      m.isAdmin,
  );
  if (!stillHere && !isAdminHere) {
    db.memberships = db.memberships.filter(
      (m) =>
        !(m.accountId === removedId && m.organizationId === unit.organizationId),
    );
  }

  recordUnitChange(
    viewer,
    unit,
    `Removed ${removedName} as ${role} of unit ${unit.unitNumber}`,
  );
  return getUnitIn(viewer, unitId);
}

/** Every change to who lives where is announced and logged. */
function recordUnitChange(
  viewer: Viewer,
  unit: seed.UnitRecord,
  action: string,
): void {
  const now = new Date().toISOString();

  db.notifications.unshift({
    id: newId("n"),
    organizationId: unit.organizationId,
    recipientUnitId: null,
    type: "UNIT_LIST_CHANGED",
    title: `Unit ${unit.unitNumber} was updated`,
    body: "The register of owners and tenants has changed.",
    href: routes.units,
    createdAt: now,
  });
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: unit.organizationId,
    actor: actorName(viewer),
    action,
    createdAt: now,
  });
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

/**
 * Everything addressed to this reader, across every building in the panel.
 *
 * Notifications are the one surface that ignores the building selector. Being
 * told that a vote in your other building closes tomorrow is the whole point of
 * a bell, and a notice you have to go looking for is a notice that failed. Each
 * item carries its building instead, so the list stays readable.
 */
function visibleNotifications(scoped: ScopedViewer): seed.NotificationRecord[] {
  const unitIds = new Set(
    scoped.memberships.flatMap((m) =>
      m.units.map((u) => u.unitId).filter((id): id is string => id !== null),
    ),
  );
  const orgIds = new Set(scoped.memberships.map((m) => m.orgId));

  return db.notifications
    .filter((n) => orgIds.has(n.organizationId))
    // A broadcast reaches everyone in the building, including an administrator
    // with no unit there. A targeted notice reaches only the unit named.
    .filter((n) => n.recipientUnitId === null || unitIds.has(n.recipientUnitId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function toNotification(
  scoped: ScopedViewer,
  n: seed.NotificationRecord,
): AppNotification {
  const org = scoped.memberships.find((m) => m.orgId === n.organizationId);

  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    href: n.href,
    createdAt: n.createdAt,
    // Read state belongs to the reader, not to their flat: an administrator
    // without a unit still reads, and a person moving out does not un-read.
    read: db.readNotifications.has(`${scoped.userId}:${n.id}`),
    org: { id: n.organizationId, name: org?.orgName ?? "" },
  };
}

/**
 * The demo's `GET /notifications`: the same page shape as Core, in one page, since
 * the demo holds a handful.
 */
export function listNotifications(scoped: ScopedViewer): NotificationPage {
  return {
    items: visibleNotifications(scoped).map((n) => toNotification(scoped, n)),
    nextCursor: null,
  };
}

/**
 * The demo's `POST /notifications/read`. As in Core, one id the reader cannot see
 * refuses the whole batch with a 404 and marks nothing, so an id in someone else's
 * building cannot be probed for existence.
 */
export function markNotificationsRead(scoped: ScopedViewer, ids: readonly string[]): void {
  const visible = new Set(visibleNotifications(scoped).map((n) => n.id));
  if (!ids.every((id) => visible.has(id))) {
    throw new ApiError(404, "The notification was not found.");
  }
  for (const id of ids) db.readNotifications.add(`${scoped.userId}:${id}`);
}

/* ------------------------------------------------------------------ */
/* Scope: how one building's answer becomes every building's           */
/* ------------------------------------------------------------------ */

/**
 * Rebuilds a single-building viewer from an aggregate one.
 *
 * Everything above this line answers "what is in *this* building" and takes a
 * plain `Viewer`. Everything below spans the scope by asking those same
 * functions once per building. There is no second set of selectors that knows
 * about lists of buildings, and therefore no second place for a filter to be
 * forgotten.
 */
function viewerFor(scoped: ScopedViewer, membership: OrgMembership): Viewer {
  return {
    userId: scoped.userId,
    name: scoped.name,
    email: scoped.email,
    panel: scoped.panel,
    role: roleOf(scoped.panel, membership),
    ...membership,
  };
}

/**
 * The viewer as seen inside the building a record belongs to.
 *
 * This is what lets an aggregated list stay clickable: the record names its
 * building, so acting on it never needs the session to be pointed anywhere in
 * particular. A record in a building the viewer does not belong to is "not
 * found" rather than "forbidden" — they have no business learning the id
 * exists.
 */
function viewerIn(scoped: ScopedViewer, orgId: string, missing: string): Viewer {
  const membership = scoped.memberships.find((m) => m.orgId === orgId);
  if (!membership) throw new ApiError(404, missing);
  return viewerFor(scoped, membership);
}

/** Runs a per-building selector over everything in scope. */
function acrossScope<T>(scoped: ScopedViewer, fn: (viewer: Viewer) => T[]): T[] {
  return scoped.memberships.flatMap((membership) => fn(viewerFor(scoped, membership)));
}

/* ------------------------------------------------------------------ */
/* Motions — scope layer                                               */
/* ------------------------------------------------------------------ */

export function listMotions(
  scoped: ScopedViewer,
  scope: "active" | "past",
): MotionSummary[] {
  return acrossScope(scoped, (viewer) => listMotionsIn(viewer, scope)).sort((a, b) =>
    scope === "active"
      ? a.closesAt.localeCompare(b.closesAt)
      : b.closesAt.localeCompare(a.closesAt),
  );
}

const MOTION_NOT_FOUND = "Motion not found.";

function motionOrg(motionId: string): string {
  const motion = db.motions.find((m) => m.id === motionId);
  if (!motion) throw new ApiError(404, MOTION_NOT_FOUND);
  return motion.organizationId;
}

export function getMotion(scoped: ScopedViewer, motionId: string): MotionDetail {
  return getMotionIn(
    viewerIn(scoped, motionOrg(motionId), MOTION_NOT_FOUND),
    motionId,
  );
}

export function castVote(
  scoped: ScopedViewer,
  motionId: string,
  choice: VoteChoice,
  unitId: string,
): MotionDetail {
  return castVoteIn(
    viewerIn(scoped, motionOrg(motionId), MOTION_NOT_FOUND),
    motionId,
    choice,
    unitId,
  );
}

/**
 * The demo's ballot routes, answering with Core's statuses and bodies so the BFF reads
 * them through the same checks. The receipt's values are random: the demo has no chain.
 */
function coreBallotAnswer(run: () => CoreBallotAnswer): CoreBallotAnswer {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 409) {
      return { status: 409, body: { outcome: "rejected", errorCode: "motion_not_open" } };
    }
    return { status: 403, body: { outcome: "refused", errorCode: "access_refused" } };
  }
}

export function castCoreBallot(
  scoped: ScopedViewer,
  motionId: string,
  { unitId, choice }: BallotCastBody,
): CoreBallotAnswer {
  return coreBallotAnswer(() => {
    castVote(scoped, motionId, choice === "yes" ? "YES" : "NO", unitId);
    const random = () => crypto.randomUUID().replaceAll("-", "");
    return {
      status: 201,
      body: {
        motion_id: motionId,
        unit_id: unitId,
        choice,
        salt: random(),
        leaf_hash: `${random()}${random()}`,
      },
    };
  });
}

export function withdrawCoreBallot(
  scoped: ScopedViewer,
  motionId: string,
  unitId: string,
): CoreBallotAnswer {
  return coreBallotAnswer(() => {
    requireBallotUnit(viewerIn(scoped, motionOrg(motionId), MOTION_NOT_FOUND), motionId, unitId);
    db.ballots = db.ballots.filter(
      (ballot) => ballot.motionId !== motionId || ballot.unitId !== unitId,
    );
    return { status: 204, body: null };
  });
}

export function cancelMotion(
  scoped: ScopedViewer,
  motionId: string,
  reason: string,
): MotionDetail {
  return cancelMotionIn(
    viewerIn(scoped, motionOrg(motionId), MOTION_NOT_FOUND),
    motionId,
    reason,
  );
}

export function sealMotion(scoped: ScopedViewer, motionId: string): MotionDetail {
  return sealMotionIn(
    viewerIn(scoped, motionOrg(motionId), MOTION_NOT_FOUND),
    motionId,
  );
}

export function createMotion(
  scoped: ScopedViewer,
  input: CreateMotionInput,
  publish: boolean,
): MotionSummary {
  return createMotionIn(
    viewerIn(scoped, input.orgId, "That building is not available in this panel."),
    input,
    publish,
  );
}

/* ------------------------------------------------------------------ */
/* Motion drafts — the shape Core serves, for the showroom             */
/* ------------------------------------------------------------------ */

/** Exactly the DTO of `catalog-metadata.ts`: no votes, turnout or results. */
function toCoreMotion(motion: seed.MotionRecord): CoreMotion {
  const created = motion.createdAt ?? motion.opensAt;
  return {
    id: motion.id,
    organizationId: motion.organizationId,
    title: motion.title,
    description: motion.description,
    status: motion.status as CoreMotion["status"],
    voteType: motion.motionType,
    quorumThreshold: percentToRatio(String(motion.quorumThreshold)) ?? "0.0000",
    passingThreshold: motion.passingThreshold ?? "0.5000",
    opensAt: motion.opensAt,
    closesAt: motion.closesAt,
    createdAt: created,
    updatedAt: motion.updatedAt ?? created,
    publishedAt: motion.publishedAt,
  };
}

const DRAFT_STATUSES: MotionStatus[] = ["DRAFT", "IN_PROGRESS"];
const ACTIVE_STATUSES: MotionStatus[] = ["PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED"];

function inMotionScope(status: MotionStatus, scope: MotionScope): boolean {
  if (scope === "drafts") return DRAFT_STATUSES.includes(status);
  if (scope === "active") return ACTIVE_STATUSES.includes(status);
  return !DRAFT_STATUSES.includes(status) && !ACTIVE_STATUSES.includes(status);
}

/**
 * The motion, or the same 404 for a missing one, a foreign one, and a draft the
 * viewer may not see, so a status cannot reveal which of them it was.
 */
function visibleMotion(scoped: ScopedViewer, motionId: string) {
  const motion = db.motions.find((m) => m.id === motionId);
  const membership = scoped.memberships.find((m) => m.orgId === motion?.organizationId);
  if (!motion || !membership) throw new ApiError(404, MOTION_NOT_FOUND);

  const viewer = viewerFor(scoped, membership);
  if (DRAFT_STATUSES.includes(motion.status) && !can(viewer.role, "motion:create")) {
    throw new ApiError(404, MOTION_NOT_FOUND);
  }
  return { motion, viewer };
}

/** What an administrator can change: for anyone else it does not exist. */
function manageableMotion(scoped: ScopedViewer, motionId: string) {
  const found = visibleMotion(scoped, motionId);
  if (!can(found.viewer.role, "motion:create")) throw new ApiError(404, MOTION_NOT_FOUND);
  return found;
}

export function readCoreMotion(scoped: ScopedViewer, motionId: string): CoreMotion {
  return toCoreMotion(visibleMotion(scoped, motionId).motion);
}

const CORE_MOTION_PAGE_SIZE = 50;

/** Ordered by id and paged by an opaque cursor, as Core is, not by date. */
export function listCoreMotions(
  scoped: ScopedViewer,
  orgId: string,
  scope: MotionScope,
  cursor?: string,
): { items: CoreMotion[]; nextCursor: string | null } {
  const viewer = viewerIn(scoped, orgId, MOTION_NOT_FOUND);
  if (scope === "drafts" && !can(viewer.role, "motion:create")) {
    throw new ApiError(404, MOTION_NOT_FOUND);
  }

  const offset = cursor === undefined ? 0 : Number(Buffer.from(cursor, "base64url").toString());
  if (!Number.isInteger(offset) || offset < 0) throw new ApiError(400, "The cursor is invalid.");

  const all = db.motions
    .filter((m) => m.organizationId === orgId && inMotionScope(m.status, scope))
    .sort((a, b) => a.id.localeCompare(b.id));
  const end = offset + CORE_MOTION_PAGE_SIZE;

  return {
    items: all.slice(offset, end).map(toCoreMotion),
    nextCursor: end < all.length ? Buffer.from(String(end)).toString("base64url") : null,
  };
}

export function createCoreMotionDraft(
  scoped: ScopedViewer,
  body: CoreMotionCreateBody,
): CoreMotion {
  const viewer = viewerIn(scoped, body.organizationId, MOTION_NOT_FOUND);
  if (!can(viewer.role, "motion:create")) throw new ApiError(404, MOTION_NOT_FOUND);
  if (!hasMinimumVotingWindow(body.opensAt, body.closesAt)) {
    throw new ApiError(400, "The request contains invalid input.");
  }

  const now = new Date().toISOString();
  const motion: seed.MotionRecord = {
    id: newId("m"),
    organizationId: body.organizationId,
    title: body.title,
    description: body.description,
    choiceMeaning: { yes: "", no: "", abstain: "" },
    motionType: body.voteType,
    status: "DRAFT",
    quorumThreshold: Number(ratioToPercent(body.quorumThreshold)),
    passingThreshold: body.passingThreshold,
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
    opensAt: body.opensAt,
    closesAt: body.closesAt,
    amendment: null,
    attachment: null,
    cancellationReason: null,
    decision: null,
  };
  db.motions.push(motion);
  return toCoreMotion(motion);
}

export function patchCoreMotionDraft(
  scoped: ScopedViewer,
  motionId: string,
  body: CoreMotionPatchBody,
): CoreMotion {
  const { motion } = manageableMotion(scoped, motionId);
  if (motion.status !== "DRAFT") {
    throw new ApiError(409, "The motion can no longer be edited.");
  }

  const opensAt = body.opensAt ?? motion.opensAt;
  const closesAt = body.closesAt ?? motion.closesAt;
  if (!hasMinimumVotingWindow(opensAt, closesAt)) {
    throw new ApiError(400, "The request contains invalid input.");
  }

  if (body.title !== undefined) motion.title = body.title;
  if (body.description !== undefined) motion.description = body.description;
  if (body.voteType !== undefined) motion.motionType = body.voteType;
  if (body.quorumThreshold !== undefined) {
    motion.quorumThreshold = Number(ratioToPercent(body.quorumThreshold));
  }
  if (body.passingThreshold !== undefined) motion.passingThreshold = body.passingThreshold;
  motion.opensAt = opensAt;
  motion.closesAt = closesAt;
  motion.updatedAt = new Date().toISOString();
  return toCoreMotion(motion);
}

/** A replay on a published motion answers the same 200 and notifies nobody again. */
export function publishCoreMotion(scoped: ScopedViewer, motionId: string): CoreMotion {
  const { motion, viewer } = manageableMotion(scoped, motionId);
  if (motion.status === "PUBLISHED") return toCoreMotion(motion);
  if (motion.status !== "DRAFT") {
    throw new ApiError(409, "The motion can no longer be published.");
  }

  const now = new Date().toISOString();
  motion.status = "PUBLISHED";
  motion.publishedAt = now;
  motion.updatedAt = now;

  db.notifications.unshift({
    id: newId("n"),
    organizationId: motion.organizationId,
    recipientUnitId: null,
    type: "MOTION_PUBLISHED",
    title: `New motion published: ${motion.title}`,
    body: "Review the motion before voting opens.",
    href: routes.motion(motion.id),
    createdAt: now,
  });
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: motion.organizationId,
    actor: actorName(viewer),
    action: `Published motion “${motion.title}”`,
    createdAt: now,
  });

  return toCoreMotion(motion);
}

/* ------------------------------------------------------------------ */
/* Bylaws — scope layer                                                */
/* ------------------------------------------------------------------ */

export function listClauses(
  scoped: ScopedViewer,
  includeRepealed: boolean,
): ClauseSummary[] {
  return byBuildingThen(
    acrossScope(scoped, (viewer) => listClausesIn(viewer, includeRepealed)),
    (a, b) => compareRecordNumber(a.clauseNumber, b.clauseNumber),
  );
}

const CLAUSE_NOT_FOUND = "Clause not found.";

export function getClause(scoped: ScopedViewer, clauseId: string): ClauseDetail {
  const clause = db.clauses.find((c) => c.id === clauseId);
  if (!clause) throw new ApiError(404, CLAUSE_NOT_FOUND);
  return getClauseIn(
    viewerIn(scoped, clause.organizationId, CLAUSE_NOT_FOUND),
    clauseId,
  );
}

/** Clause options for the create-motion form, for one chosen building. */
export function listActiveClauseOptions(
  scoped: ScopedViewer,
  orgId: string,
): { id: string; label: string }[] {
  return listActiveClauseOptionsIn(
    viewerIn(scoped, orgId, "That building is not available in this panel."),
  );
}

/* ------------------------------------------------------------------ */
/* Proposals — scope layer                                             */
/* ------------------------------------------------------------------ */

export function listProposals(
  scoped: ScopedViewer,
  status: "open" | "archived",
): Proposal[] {
  const proposals = acrossScope(scoped, (viewer) => listProposalsIn(viewer, status));
  return status === "open"
    ? proposals.sort((a, b) => b.upCount - b.downCount - (a.upCount - a.downCount))
    : proposals.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
}

const PROPOSAL_NOT_FOUND = "Proposal not found.";

function proposalOrg(proposalId: string): string {
  const proposal = db.proposals.find((p) => p.id === proposalId);
  if (!proposal) throw new ApiError(404, PROPOSAL_NOT_FOUND);
  return proposal.organizationId;
}

export function getProposal(scoped: ScopedViewer, proposalId: string): Proposal {
  return getProposalIn(
    viewerIn(scoped, proposalOrg(proposalId), PROPOSAL_NOT_FOUND),
    proposalId,
  );
}

export function createProposal(
  scoped: ScopedViewer,
  input: CreateProposalInput,
): Proposal {
  return createProposalIn(
    viewerIn(scoped, input.orgId, "That building is not available in this panel."),
    input,
  );
}

export function reactToProposal(
  scoped: ScopedViewer,
  proposalId: string,
  reaction: Reaction | null,
): Proposal {
  return reactToProposalIn(
    viewerIn(scoped, proposalOrg(proposalId), PROPOSAL_NOT_FOUND),
    proposalId,
    reaction,
  );
}

export function archiveProposal(
  scoped: ScopedViewer,
  proposalId: string,
  reason: string,
): Proposal {
  return archiveProposalIn(
    viewerIn(scoped, proposalOrg(proposalId), PROPOSAL_NOT_FOUND),
    proposalId,
    reason,
  );
}

/* ------------------------------------------------------------------ */
/* Residents — scope layer                                             */
/* ------------------------------------------------------------------ */

export function listUnits(scoped: ScopedViewer): UnitSummary[] {
  return byBuildingThen(
    acrossScope(scoped, listUnitsIn),
    (a, b) => compareRecordNumber(a.unitNumber, b.unitNumber),
  );
}

const UNIT_NOT_FOUND = "Unit not found.";

function unitOrg(unitId: string): string {
  const unit = db.units.find((u) => u.id === unitId);
  if (!unit) throw new ApiError(404, UNIT_NOT_FOUND);
  return unit.organizationId;
}

export function getUnit(scoped: ScopedViewer, unitId: string): UnitDetail {
  return getUnitIn(viewerIn(scoped, unitOrg(unitId), UNIT_NOT_FOUND), unitId);
}

export function createUnit(
  scoped: ScopedViewer,
  input: CreateUnitInput,
): UnitSummary {
  return createUnitIn(
    viewerIn(scoped, input.orgId, "That building is not available in this panel."),
    input,
  );
}

export function deleteUnit(scoped: ScopedViewer, unitId: string): void {
  deleteUnitIn(viewerIn(scoped, unitOrg(unitId), UNIT_NOT_FOUND), unitId);
}

export function claimInvite(identity: AuthIdentity, token: string): AuthIdentity {
  return claimInviteIn(identity, token);
}

/**
 * Erases the account: it can no longer sign in, and its tenures end. Retained
 * records stay. The refusal is Core's, and the same for a wrong password and a
 * missing account, so it tells nobody which one it was.
 */
export function eraseAccount(identity: AuthIdentity, password: string): void {
  const index = db.accounts.findIndex((a) => a.id === identity.userId);
  if (index === -1 || db.accounts[index].password !== password) {
    throw new ErasureRefusedError("Account erasure could not be authorized.");
  }

  db.accounts.splice(index, 1);
  db.memberships = db.memberships.filter((m) => m.accountId !== identity.userId);
  for (const unit of db.units) {
    if (unit.ownerAccountId === identity.userId) unit.ownerAccountId = null;
    if (unit.tenantAccountId === identity.userId) unit.tenantAccountId = null;
  }
}

/**
 * The demo's stand-in for `POST /auth/account-export`: the same top-level keys as
 * Core's file, filled from the store. Never the password, as in Core.
 */
export function exportAccount(identity: AuthIdentity): Record<string, unknown> {
  const account = db.accounts.find((a) => a.id === identity.userId);
  if (!account) throw new ApiError(401, "Your session has expired. Sign in again.");

  return {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    demo: "This file comes from the demo store, not from Core.",
    profile: {
      id: account.id,
      email: account.email,
      name: account.name,
      firstName: account.firstName ?? null,
      lastName: account.lastName ?? null,
    },
    memberships: identity.memberships,
    organization_history: {
      admin_assignments: db.memberships
        .filter((m) => m.accountId === account.id && m.isAdmin)
        .map((m) => ({ organizationId: m.organizationId })),
      requests: db.organizationRequests.filter((r) => r.requesterUserId === account.id),
    },
    claimed_invitations: [],
    authored_motions: [],
    motion_status_transitions: [],
    unit_ballots_note:
      "These are your units' latest ballots on motions where you were eligible to vote. A co-owner may have cast them.",
    unit_ballots: [],
    unit_ballot_motion_statuses: [],
  };
}

/* ------------------------------------------------------------------ */
/* Organization requests                                               */
/* ------------------------------------------------------------------ */

/**
 * How many unreviewed requests one account may hold in the demo. Core will own
 * its own number; the screens only ever read `canRequestMore`.
 */
const PENDING_REQUEST_LIMIT = 2;

function pendingRequestsOf(userId: string): seed.OrganizationRequestRecord[] {
  return db.organizationRequests.filter(
    (request) => request.requesterUserId === userId && request.status === "PENDING",
  );
}

/** Answers what `POST /organizations/requests` answers, and refuses likewise. */
export function createOrganizationRequest(
  identity: AuthIdentity,
  body: { name: string; address: string | null },
): seed.OrganizationRequestRecord {
  if (pendingRequestsOf(identity.userId).length >= PENDING_REQUEST_LIMIT) {
    throw new ApiError(409, "You already have a pending organization request.");
  }

  const now = new Date().toISOString();
  const request: seed.OrganizationRequestRecord = {
    id: newId("req"),
    requesterUserId: identity.userId,
    organizationName: body.name,
    address: body.address,
    status: "PENDING",
    reviewedByUserId: null,
    reviewedAt: null,
    rejectionReason: null,
    createdAt: now,
    updatedAt: now,
  };
  db.organizationRequests.unshift(request);
  return request;
}

/** The proposed `GET /organizations/requests/mine`, newest first. */
export function listOwnOrganizationRequests(identity: AuthIdentity): {
  items: seed.OrganizationRequestRecord[];
  canRequestMore: boolean;
} {
  return {
    items: db.organizationRequests.filter(
      (request) => request.requesterUserId === identity.userId,
    ),
    canRequestMore: pendingRequestsOf(identity.userId).length < PENDING_REQUEST_LIMIT,
  };
}

/** The proposed `DELETE /organizations/requests/:requestId`. */
export function withdrawOrganizationRequest(
  identity: AuthIdentity,
  requestId: string,
): void {
  const index = db.organizationRequests.findIndex(
    (request) =>
      request.id === requestId && request.requesterUserId === identity.userId,
  );
  if (index === -1) {
    throw new ApiError(404, "The organization request was not found.");
  }
  if (db.organizationRequests[index].status !== "PENDING") {
    throw new ApiError(409, "The organization request has already been reviewed.");
  }

  db.organizationRequests.splice(index, 1);
}

/**
 * The same counts as the Core path, from the store's own shape.
 *
 * A unit here carries its two seats directly rather than a membership list, so
 * "occupied" is "either seat filled" and a resident is a distinct account id.
 * The two implementations agree on the numbers, not on how they reach them.
 */
/**
 * Renames a building, or corrects where it is.
 *
 * Mirrors the Core path down to what it refuses: the viewer has to administer
 * this particular building, and `address: null` clears while an omitted key
 * leaves the value alone.
 */
export function updateBuilding(
  scoped: ScopedViewer,
  orgId: string,
  changes: { name?: string; address?: string | null },
): EstateSummary {
  const viewer = viewerIn(scoped, orgId, "Building not found.");
  requireCan(viewer, "building:edit");

  const org = db.organizations.find((o) => o.id === orgId);
  if (!org) throw new ApiError(404, "Building not found.");

  if (changes.name !== undefined) org.name = changes.name;
  if (changes.address !== undefined) org.address = changes.address;

  const [summary] = estateSummary({ ...scoped, memberships: [membershipOf(scoped, orgId)] });
  return summary;
}

/**
 * The proposed `DELETE /organizations/:id`, for the showroom only. It always
 * answers with a date, so the demo can show the waiting screen. The real rules
 * and the real period are Core's.
 */
const DEMO_DELETION_DELAY_MS = 30 * 24 * 60 * 60 * 1000;

export function requestOrganizationDeletion(
  scoped: ScopedViewer,
  orgId: string,
): { scheduledDeletionAt: string } {
  const viewer = viewerIn(scoped, orgId, "Building not found.");
  requireCan(viewer, "building:delete");

  const org = db.organizations.find((o) => o.id === orgId);
  if (!org) throw new ApiError(404, "Building not found.");

  org.scheduledDeletionAt ??= new Date(Date.now() + DEMO_DELETION_DELAY_MS).toISOString();
  return { scheduledDeletionAt: org.scheduledDeletionAt };
}

export function estateSummary(scoped: ScopedViewer): EstateSummary[] {
  return acrossScope(scoped, (viewer) => {
    requireCan(viewer, "resident:view");
    const org = viewer;
    const units = db.units.filter((unit) => unit.organizationId === org.orgId);
    const held = units.filter(
      (unit) => unit.ownerAccountId !== null || unit.tenantAccountId !== null,
    );
    const people = new Set(
      units.flatMap((unit) =>
        [unit.ownerAccountId, unit.tenantAccountId].filter(
          (id): id is string => id !== null,
        ),
      ),
    );

    // Read from `db` and not from the session's copy of the building: this is a
    // live reading, and it is where the name is edited. Trusting the session
    // would show an administrator their old name back the moment they changed
    // it — the same rule the Core path follows.
    const record = db.organizations.find((o) => o.id === org.orgId);

    return [{
      org: { id: org.orgId, name: record?.name ?? org.orgName ?? "" },
      address: record ? record.address : org.orgAddress,
      scheduledDeletionAt: record?.scheduledDeletionAt ?? null,
      units: units.length,
      occupiedUnits: held.length,
      vacantUnits: units.length - held.length,
      residents: people.size,
      owners: new Set(
        units.map((unit) => unit.ownerAccountId).filter((id): id is string => id !== null),
      ).size,
      tenants: new Set(
        units.map((unit) => unit.tenantAccountId).filter((id): id is string => id !== null),
      ).size,
      pendingInvites: db.invites.filter(
        (invite) => invite.organizationId === org.orgId && invite.status === "PENDING",
      ).length,
    }];
  });
}

export function addResident(
  scoped: ScopedViewer,
  unitId: string,
  input: { email: string; role: ResidentRole },
): ResidentAdded {
  return addResidentIn(
    viewerIn(scoped, unitOrg(unitId), UNIT_NOT_FOUND),
    unitId,
    input,
  );
}

export function revokeInvite(
  scoped: ScopedViewer,
  unitId: string,
  inviteId: string,
): UnitDetail {
  return revokeInviteIn(
    viewerIn(scoped, unitOrg(unitId), UNIT_NOT_FOUND),
    unitId,
    inviteId,
  );
}

export function endMembership(
  scoped: ScopedViewer,
  unitId: string,
  membershipId: string,
): UnitDetail {
  return endMembershipIn(
    viewerIn(scoped, unitOrg(unitId), UNIT_NOT_FOUND),
    unitId,
    membershipId,
  );
}

/* ------------------------------------------------------------------ */
/* Search — scope layer                                                */
/* ------------------------------------------------------------------ */

export function search(scoped: ScopedViewer, rawQuery: string): SearchResult[] {
  return byBuildingThen(
    acrossScope(scoped, (viewer) => searchIn(viewer, rawQuery)),
    () => 0,
  );
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

const IN_FLIGHT_STATUSES = new Set(["PUBLISHED", "OPEN"]);

/**
 * Grouped by meaning, not by building.
 *
 * A resident asks "what do I have to vote on", not "what does building 2
 * want" — so one list of motions across everything they belong to, each card
 * naming its own building. The same holds for the administrative view: the
 * queue of things waiting on a person is one queue.
 */
export function getDashboard(scoped: ScopedViewer): DashboardSummary {
  if (scoped.panel !== "admin") {
    return {
      panel: "resident",
      activeMotions: listMotions(scoped, "active"),
      topProposals: listProposals(scoped, "open").slice(0, 3),
      recentNotifications: listNotifications(scoped).items.slice(0, 4),
    };
  }

  const now = Date.now();
  const orgIds = new Set(scoped.memberships.map((m) => m.orgId));
  const motions = db.motions
    .filter((m) => orgIds.has(m.organizationId))
    .map(openIfDue);
  const units = db.units.filter((u) => orgIds.has(u.organizationId));
  const proposals = db.proposals.filter((p) => orgIds.has(p.organizationId));

  const summarise = (records: seed.MotionRecord[]) =>
    records.map((m) =>
      toMotionSummary(viewerFor(scoped, membershipOf(scoped, m.organizationId)), m),
    );

  return {
    panel: "admin",
    sealFailedMotions: summarise(motions.filter((m) => m.status === "SEAL_FAILED")),
    // Voting is over by the clock but the result is not recorded yet. This is
    // the one thing on the dashboard that is genuinely waiting on a person.
    awaitingSeal: summarise(
      motions.filter((m) => m.status === "OPEN" && new Date(m.closesAt).getTime() <= now),
    ),
    draftMotions: summarise(motions.filter((m) => m.status === "DRAFT")),
    inFlightMotions: summarise(
      motions
        .filter((m) => IN_FLIGHT_STATUSES.has(m.status))
        .sort((a, b) => a.closesAt.localeCompare(b.closesAt)),
    ),
    topProposals: listProposals(scoped, "open").slice(0, 3),
    actionLog: db.adminLog
      .filter((l) => orgIds.has(l.organizationId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 8)
      .map((entry) => ({
        id: entry.id,
        org: orgRef(entry.organizationId),
        actor: entry.actor,
        action: entry.action,
        createdAt: entry.createdAt,
      })),
    activeUnits: units.filter((u) => u.status === "active").length,
    inactiveUnits: units.filter((u) => u.status === "inactive").length,
    openProposals: proposals.filter((p) => p.status === "open").length,
  };
}

/** The membership for a building already known to be in scope. */
function membershipOf(scoped: ScopedViewer, orgId: string): OrgMembership {
  const membership = scoped.memberships.find((m) => m.orgId === orgId);
  if (!membership) throw new ApiError(404, "Building not found.");
  return membership;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

function excerpt(text: string, query: string): string {
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return text.slice(0, 160);
  const start = Math.max(0, index - 60);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 180)}…`;
}

function searchIn(viewer: Viewer, rawQuery: string): SearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (query.length < MIN_QUERY_LENGTH) return [];

  const results: SearchResult[] = [];

  for (const clause of db.clauses) {
    if (clause.organizationId !== viewer.orgId) continue;
    if (clause.status === "superseded") continue;
    const haystack = `${clause.clauseNumber} ${clause.title} ${clause.text}`;
    if (!haystack.toLowerCase().includes(query)) continue;
    results.push({
      id: clause.id,
      org: orgRef(clause.organizationId),
      type: "bylaw",
      title: `${clause.clauseNumber} — ${clause.title}`,
      excerpt: excerpt(clause.text, query),
      href: routes.bylawClause(clause.id),
    });
  }

  for (const motion of db.motions) {
    if (motion.organizationId !== viewer.orgId) continue;
    if (motion.status === "DRAFT" && !canSeeDrafts(viewer)) continue;
    const haystack = `${motion.title} ${motion.description}`;
    if (!haystack.toLowerCase().includes(query)) continue;
    results.push({
      id: motion.id,
      org: orgRef(motion.organizationId),
      type: "motion",
      title: motion.title,
      excerpt: excerpt(motion.description, query),
      href: routes.motion(motion.id),
    });
  }

  // The directory is administrative, so search must not become a side door
  // into it: a resident searching a neighbour's name finds nothing here.
  const units = can(viewer.role, "resident:view") ? listUnitsIn(viewer) : [];

  for (const unit of units) {
    const haystack = `${unit.unitNumber} ${unit.ownerName ?? ""} ${unit.tenantName ?? ""}`;
    if (!haystack.toLowerCase().includes(query)) continue;
    results.push({
      id: unit.id,
      org: unit.org,
      type: "resident",
      title: `Unit ${unit.unitNumber}`,
      excerpt: [
        unit.ownerName ? `Owner: ${unit.ownerName}` : "No owner assigned",
        unit.tenantName ? `Tenant: ${unit.tenantName}` : "No tenant",
      ].join(" · "),
      href: routes.unit(unit.id),
    });
  }

  return results;
}

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function getSettings(viewer: ScopedViewer): AccountSettings {
  const account = db.accounts.find((a) => a.id === viewer.userId);
  if (!account) throw new ApiError(404, "Account not found.");
  return {
    name: account.name,
    firstName: account.firstName ?? null,
    lastName: account.lastName ?? null,
    email: account.email,
    authProvider: account.authProvider,
    twoFactorEnabled: account.twoFactorEnabled,
    canEditProfile: true,
    access: membershipsOf(account),
  };
}

export function updateProfile(viewer: ScopedViewer, patch: ProfilePatch): AccountSettings {
  const account = db.accounts.find((a) => a.id === viewer.userId);
  if (!account) throw new ApiError(404, "Account not found.");
  if (patch.firstName !== undefined) account.firstName = patch.firstName;
  if (patch.lastName !== undefined) account.lastName = patch.lastName;
  account.name = [account.firstName, account.lastName].filter(Boolean).join(" ");
  return getSettings(viewer);
}

/** Clause options for the create-motion form. */
function listActiveClauseOptionsIn(
  viewer: Viewer,
): { id: string; label: string }[] {
  return db.clauses
    .filter((c) => c.organizationId === viewer.orgId && c.status === "active")
    .sort((a, b) => compareRecordNumber(a.clauseNumber, b.clauseNumber))
    .map((c) => ({ id: c.id, label: `${c.clauseNumber} — ${c.title}` }));
}
