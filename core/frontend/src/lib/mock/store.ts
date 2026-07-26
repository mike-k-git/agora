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

import type {
  AccountSettings,
  AdminOverview,
  AppNotification,
  AuthIdentity,
  ClauseDetail,
  ClauseSummary,
  ClauseVersion,
  CreateMotionInput,
  CreateProposalInput,
  DashboardSummary,
  MotionDetail,
  MotionSummary,
  OrgMembership,
  Proposal,
  Reaction,
  SearchResult,
  UnitDetail,
  UnitParticipation,
  UnitSummary,
  VoteChoice,
} from "@/lib/api/types";
import * as seed from "@/lib/mock/seed";
import { routes } from "@/lib/routes";

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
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
  clauses: seed.ClauseRecord[];
  motions: seed.MotionRecord[];
  ballots: seed.BallotRecord[];
  proposals: seed.ProposalRecord[];
  reactions: seed.ReactionRecord[];
  notifications: seed.NotificationRecord[];
  readNotifications: Set<string>;
  adminLog: seed.AdminLogRecord[];
  nextId: number;
};

function createDb(): Db {
  return {
    organizations: [...seed.organizations],
    accounts: [...seed.accounts],
    memberships: [...seed.memberships],
    units: [...seed.units],
    clauses: [...seed.clauses],
    motions: [...seed.motions],
    ballots: [...seed.ballots],
    proposals: [...seed.proposals],
    reactions: [...seed.reactions],
    notifications: [...seed.notifications],
    readNotifications: new Set(seed.readNotifications),
    adminLog: [...seed.adminLog],
    nextId: 1,
  };
}

const globalForDb = globalThis as unknown as { __agoraDb?: Db };
const db: Db = (globalForDb.__agoraDb ??= createDb());

function newId(prefix: string): string {
  return `${prefix}-${db.nextId++}-${Date.now().toString(36)}`;
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

/** The account's unit inside one specific building. */
function unitOf(accountId: string, orgId: string): seed.UnitRecord | undefined {
  return db.units.find(
    (u) =>
      u.organizationId === orgId &&
      (u.ownerAccountId === accountId || u.tenantAccountId === accountId),
  );
}

function membershipsOf(account: seed.AccountRecord): OrgMembership[] {
  return db.memberships
    .filter((m) => m.accountId === account.id)
    .flatMap((membership) => {
      const org = db.organizations.find((o) => o.id === membership.organizationId);
      if (!org) return [];

      const unit = unitOf(account.id, org.id);
      return [
        {
          orgId: org.id,
          orgName: org.name,
          orgAddress: org.address,
          isAdmin: membership.isAdmin,
          unitRole: !unit
            ? null
            : unit.tenantAccountId === account.id
              ? ("TENANT" as const)
              : ("OWNER" as const),
          unit: unit?.unitNumber ?? null,
          unitId: unit?.id ?? null,
        },
      ];
    });
  // Deliberately unsorted: membership order is join order, and the first one is
  // the building a session defaults to. Alphabetical ordering is a presentation
  // choice and belongs to the switcher, not here.
}

/**
 * Builds the session identity. The flat fields describe the active building;
 * `memberships` carries every building so the switcher can render without an
 * extra request. `activeOrgId` falls back to the first membership.
 */
export function buildIdentity(
  account: seed.AccountRecord,
  activeOrgId?: string,
): AuthIdentity {
  const memberships = membershipsOf(account);
  if (memberships.length === 0) {
    throw new ApiError(403, "This account does not belong to any building yet.");
  }

  const active =
    memberships.find((m) => m.orgId === activeOrgId) ?? memberships[0];

  return {
    userId: account.id,
    name: account.name,
    email: account.email,
    orgId: active.orgId,
    orgName: active.orgName,
    orgAddress: active.orgAddress,
    isAdmin: active.isAdmin,
    unitRole: active.unitRole,
    unit: active.unit,
    unitId: active.unitId,
    memberships,
  };
}

/** Returns the identity for valid credentials, or null. */
export function authenticate(email: string, password: string): AuthIdentity | null {
  const account = db.accounts.find(
    (a) => a.email.toLowerCase() === email.trim().toLowerCase(),
  );
  if (!account || account.password !== password) return null;
  return buildIdentity(account);
}

/**
 * Re-resolves the identity against a different building. Rejects buildings the
 * account is not a member of — the switcher is a client control, so the
 * membership check has to happen here.
 */
export function switchOrganization(
  viewer: AuthIdentity,
  orgId: string,
): AuthIdentity {
  const account = db.accounts.find((a) => a.id === viewer.userId);
  if (!account) throw new ApiError(404, "Account not found.");

  const isMember = db.memberships.some(
    (m) => m.accountId === account.id && m.organizationId === orgId,
  );
  if (!isMember) {
    throw new ApiError(403, "You do not belong to that building.");
  }

  return buildIdentity(account, orgId);
}

function requireAdmin(viewer: AuthIdentity): void {
  if (!viewer.isAdmin) throw new ApiError(403, "Administrator access required.");
}

function requireUnit(viewer: AuthIdentity): string {
  if (!viewer.unitId) {
    throw new ApiError(403, "Your account is not assigned to a unit yet.");
  }
  return viewer.unitId;
}

/* ------------------------------------------------------------------ */
/* Motions                                                             */
/* ------------------------------------------------------------------ */

const ACTIVE_STATUSES = new Set(["PUBLISHED", "OPEN"]);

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

function isEligible(viewer: AuthIdentity, motion: seed.MotionRecord): boolean {
  const unit = db.units.find((u) => u.id === viewer.unitId);
  if (!unit) return false;
  return eligibleAccountFor(unit, motion.motionType) === viewer.userId;
}

/** Latest ballot wins — the ballot table is append-only. */
function latestBallot(motionId: string, unitId: string): seed.BallotRecord | undefined {
  return db.ballots
    .filter((b) => b.motionId === motionId && b.unitId === unitId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
}

function toMotionSummary(viewer: AuthIdentity, motion: seed.MotionRecord): MotionSummary {
  return {
    id: motion.id,
    title: motion.title,
    motionType: motion.motionType,
    status: motion.status,
    quorumThreshold: motion.quorumThreshold,
    opensAt: motion.opensAt,
    closesAt: motion.closesAt,
    isEligible: isEligible(viewer, motion),
    myVote: viewer.unitId ? (latestBallot(motion.id, viewer.unitId)?.choice ?? null) : null,
  };
}

export function listMotions(
  viewer: AuthIdentity,
  scope: "active" | "past",
): MotionSummary[] {
  return db.motions
    .filter((m) => m.organizationId === viewer.orgId)
    .filter((m) => {
      if (m.status === "DRAFT") return viewer.isAdmin;
      return scope === "active"
        ? ACTIVE_STATUSES.has(m.status)
        : !ACTIVE_STATUSES.has(m.status);
    })
    .sort((a, b) =>
      scope === "active"
        ? a.closesAt.localeCompare(b.closesAt)
        : b.closesAt.localeCompare(a.closesAt),
    )
    .map((m) => toMotionSummary(viewer, m));
}

export function getMotion(viewer: AuthIdentity, motionId: string): MotionDetail {
  const motion = db.motions.find((m) => m.id === motionId);
  // A motion in another building is "not found" rather than "forbidden": the
  // viewer has no business learning that the id exists.
  if (
    !motion ||
    motion.organizationId !== viewer.orgId ||
    (motion.status === "DRAFT" && !viewer.isAdmin)
  ) {
    throw new ApiError(404, "Motion not found.");
  }

  const clause = motion.clauseId
    ? db.clauses.find((c) => c.id === motion.clauseId)
    : undefined;

  // A motion that failed to seal still has a recomputable tally.
  const decision =
    motion.decision ??
    (motion.status === "SEAL_FAILED" ? recomputeTally(motion) : null);

  return {
    ...toMotionSummary(viewer, motion),
    description: motion.description,
    choiceMeaning: motion.choiceMeaning,
    publishedAt: motion.publishedAt,
    clauseDiff:
      clause && motion.proposedText
        ? {
            clauseId: clause.id,
            clauseNumber: clause.clauseNumber,
            currentText: clause.text,
            proposedText: motion.proposedText,
          }
        : null,
    attachment: motion.attachment,
    cancellationReason: motion.cancellationReason,
    decision,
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

export function castVote(
  viewer: AuthIdentity,
  motionId: string,
  choice: VoteChoice,
): MotionDetail {
  const unitId = requireUnit(viewer);
  const motion = db.motions.find((m) => m.id === motionId);
  if (!motion || motion.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Motion not found.");
  }
  if (motion.status !== "OPEN") throw new ApiError(409, "Voting is not open for this motion.");
  if (!isEligible(viewer, motion)) {
    throw new ApiError(403, "Your unit is not eligible to vote on this motion.");
  }

  // Append-only: changing a vote inserts a new row rather than updating.
  db.ballots.push({
    id: newId("b"),
    motionId,
    unitId,
    choice,
    createdAt: new Date().toISOString(),
  });

  return getMotion(viewer, motionId);
}

export function createMotion(
  viewer: AuthIdentity,
  input: CreateMotionInput,
  publish: boolean,
): MotionSummary {
  requireAdmin(viewer);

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
    clauseId: input.clauseId,
    proposedText: input.proposedText,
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
      actor: viewer.name,
      action: `Published motion “${input.title}”`,
      createdAt: now,
    });
  }

  return toMotionSummary(viewer, motion);
}

export function cancelMotion(
  viewer: AuthIdentity,
  motionId: string,
  reason: string,
): MotionDetail {
  requireAdmin(viewer);
  const motion = db.motions.find((m) => m.id === motionId);
  if (!motion || motion.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Motion not found.");
  }
  if (motion.status !== "PUBLISHED" && motion.status !== "OPEN") {
    throw new ApiError(409, "Only a published or open motion can be cancelled.");
  }

  motion.status = "CANCELLED";
  motion.cancellationReason = reason;

  const now = new Date().toISOString();
  db.adminLog.unshift({
    id: newId("l"),
    organizationId: viewer.orgId,
    actor: viewer.name,
    action: `Cancelled motion “${motion.title}”`,
    createdAt: now,
  });

  return getMotion(viewer, motionId);
}

export function retrySeal(viewer: AuthIdentity, motionId: string): MotionDetail {
  requireAdmin(viewer);
  const motion = db.motions.find((m) => m.id === motionId);
  if (!motion || motion.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Motion not found.");
  }
  if (motion.status !== "SEAL_FAILED") {
    throw new ApiError(409, "This motion is not in a failed seal state.");
  }

  const tally = recomputeTally(motion);
  tally.anchoredTx = `0x${Math.random().toString(16).slice(2, 6)}…${Math.random().toString(16).slice(2, 6)}`;
  motion.decision = tally;
  motion.status =
    tally.quorumMet && tally.yesWeight > tally.noWeight ? "CLOSED_YES" : "CLOSED_NO";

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
    actor: viewer.name,
    action: `Re-sealed motion “${motion.title}”`,
    createdAt: now,
  });

  return getMotion(viewer, motionId);
}

/* ------------------------------------------------------------------ */
/* Bylaws                                                              */
/* ------------------------------------------------------------------ */

function motionRef(motionId: string | null): { id: string; title: string } | null {
  if (!motionId) return null;
  const motion = db.motions.find((m) => m.id === motionId);
  return motion ? { id: motion.id, title: motion.title } : null;
}

function toClauseSummary(clause: seed.ClauseRecord): ClauseSummary {
  return {
    id: clause.id,
    clauseNumber: clause.clauseNumber,
    title: clause.title,
    text: clause.text,
    status: clause.status,
    lastAmendedAt: clause.createdByMotionId ? clause.createdAt : null,
    sourceMotion: motionRef(clause.createdByMotionId ?? clause.repealedByMotionId),
  };
}

function compareClauseNumber(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function listClauses(
  viewer: AuthIdentity,
  includeRepealed: boolean,
): ClauseSummary[] {
  return db.clauses
    .filter((c) => c.organizationId === viewer.orgId)
    .filter((c) => c.status === "active" || (includeRepealed && c.status === "repealed"))
    .sort((a, b) => compareClauseNumber(a.clauseNumber, b.clauseNumber))
    .map(toClauseSummary);
}

export function getClause(viewer: AuthIdentity, clauseId: string): ClauseDetail {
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

function toProposal(viewer: AuthIdentity, record: seed.ProposalRecord): Proposal {
  const forProposal = db.reactions.filter((r) => r.proposalId === record.id);
  const unit = db.units.find((u) => u.id === record.submittedByUnitId);
  return {
    id: record.id,
    title: record.title,
    body: record.body,
    status: record.status,
    submittedByUnit: unit?.unitNumber ?? "—",
    createdAt: record.createdAt,
    upCount: forProposal.filter((r) => r.reaction === "up").length,
    downCount: forProposal.filter((r) => r.reaction === "down").length,
    myReaction:
      forProposal.find((r) => r.unitId === viewer.unitId)?.reaction ?? null,
    archiveReason: record.archiveReason,
    archivedAt: record.archivedAt,
  };
}

function netScore(p: Proposal): number {
  return p.upCount - p.downCount;
}

export function listProposals(
  viewer: AuthIdentity,
  status: "open" | "archived",
): Proposal[] {
  const list = db.proposals
    .filter((p) => p.organizationId === viewer.orgId && p.status === status)
    .map((p) => toProposal(viewer, p));

  return status === "open"
    ? list.sort((a, b) => netScore(b) - netScore(a))
    : list.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
}

export function getProposal(viewer: AuthIdentity, proposalId: string): Proposal {
  const record = db.proposals.find((p) => p.id === proposalId);
  if (!record || record.organizationId !== viewer.orgId) {
    throw new ApiError(404, "Proposal not found.");
  }
  return toProposal(viewer, record);
}

export function createProposal(
  viewer: AuthIdentity,
  input: CreateProposalInput,
): Proposal {
  const unitId = requireUnit(viewer);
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
export function reactToProposal(
  viewer: AuthIdentity,
  proposalId: string,
  reaction: Reaction | null,
): Proposal {
  const unitId = requireUnit(viewer);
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

export function archiveProposal(
  viewer: AuthIdentity,
  proposalId: string,
  reason: string,
): Proposal {
  requireAdmin(viewer);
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
    actor: viewer.name,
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

function toUnitSummary(unit: seed.UnitRecord): UnitSummary {
  return {
    id: unit.id,
    unitNumber: unit.unitNumber,
    ownerName: nameOf(unit.ownerAccountId),
    tenantName: nameOf(unit.tenantAccountId),
    status: unit.status,
    votingWeight: unit.weight,
  };
}

export function listUnits(viewer: AuthIdentity): UnitSummary[] {
  // Inactive units are an administrative concern only.
  return db.units
    .filter((u) => u.organizationId === viewer.orgId)
    .filter((u) => u.status === "active" || viewer.isAdmin)
    .sort((a, b) => compareClauseNumber(a.unitNumber, b.unitNumber))
    .map(toUnitSummary);
}

export function getUnit(viewer: AuthIdentity, unitId: string): UnitDetail {
  const unit = db.units.find((u) => u.id === unitId);
  if (
    !unit ||
    unit.organizationId !== viewer.orgId ||
    (unit.status !== "active" && !viewer.isAdmin)
  ) {
    throw new ApiError(404, "Unit not found.");
  }

  const isOwnUnit = viewer.unitId === unit.id;

  // Only motions that are no longer open: revealing that a unit has already
  // voted in a live vote would leak information the roster does not publish.
  const participation: UnitParticipation[] = db.motions
    .filter((m) => m.organizationId === viewer.orgId)
    .filter((m) => !ACTIVE_STATUSES.has(m.status) && m.status !== "DRAFT")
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

  return { ...toUnitSummary(unit), isOwnUnit, participation };
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

function visibleNotifications(viewer: AuthIdentity): seed.NotificationRecord[] {
  return db.notifications
    .filter((n) => n.organizationId === viewer.orgId)
    .filter((n) => n.recipientUnitId === null || n.recipientUnitId === viewer.unitId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function toNotification(viewer: AuthIdentity, n: seed.NotificationRecord): AppNotification {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    href: n.href,
    createdAt: n.createdAt,
    read: db.readNotifications.has(`${viewer.unitId}:${n.id}`),
  };
}

export function listNotifications(viewer: AuthIdentity): AppNotification[] {
  return visibleNotifications(viewer).map((n) => toNotification(viewer, n));
}

export function markNotificationRead(viewer: AuthIdentity, id: string): AppNotification[] {
  db.readNotifications.add(`${viewer.unitId}:${id}`);
  return listNotifications(viewer);
}

export function markAllNotificationsRead(viewer: AuthIdentity): AppNotification[] {
  for (const n of visibleNotifications(viewer)) {
    db.readNotifications.add(`${viewer.unitId}:${n.id}`);
  }
  return listNotifications(viewer);
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

export function getDashboard(viewer: AuthIdentity): DashboardSummary {
  return {
    identity: {
      name: viewer.name,
      unit: viewer.unit,
      unitRole: viewer.unitRole,
      isAdmin: viewer.isAdmin,
      orgName: viewer.orgName,
    },
    activeMotions: listMotions(viewer, "active"),
    recentNotifications: listNotifications(viewer).slice(0, 4),
    topProposals: listProposals(viewer, "open").slice(0, 3),
  };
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

export function search(viewer: AuthIdentity, rawQuery: string): SearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (query.length < 2) return [];

  const results: SearchResult[] = [];

  for (const clause of db.clauses) {
    if (clause.organizationId !== viewer.orgId) continue;
    if (clause.status === "superseded") continue;
    const haystack = `${clause.clauseNumber} ${clause.title} ${clause.text}`;
    if (!haystack.toLowerCase().includes(query)) continue;
    results.push({
      id: clause.id,
      type: "bylaw",
      title: `${clause.clauseNumber} — ${clause.title}`,
      excerpt: excerpt(clause.text, query),
      href: routes.bylawClause(clause.id),
    });
  }

  for (const motion of db.motions) {
    if (motion.organizationId !== viewer.orgId) continue;
    if (motion.status === "DRAFT" && !viewer.isAdmin) continue;
    const haystack = `${motion.title} ${motion.description}`;
    if (!haystack.toLowerCase().includes(query)) continue;
    results.push({
      id: motion.id,
      type: "motion",
      title: motion.title,
      excerpt: excerpt(motion.description, query),
      href: routes.motion(motion.id),
    });
  }

  for (const unit of listUnits(viewer)) {
    const haystack = `${unit.unitNumber} ${unit.ownerName ?? ""} ${unit.tenantName ?? ""}`;
    if (!haystack.toLowerCase().includes(query)) continue;
    results.push({
      id: unit.id,
      type: "resident",
      title: `Unit ${unit.unitNumber}`,
      excerpt: [
        unit.ownerName ? `Owner: ${unit.ownerName}` : "No owner assigned",
        unit.tenantName ? `Tenant: ${unit.tenantName}` : "No tenant",
      ].join(" · "),
      href: routes.resident(unit.id),
    });
  }

  return results;
}

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

export function getAdminOverview(viewer: AuthIdentity): AdminOverview {
  requireAdmin(viewer);
  const units = db.units.filter((u) => u.organizationId === viewer.orgId);
  const motions = db.motions.filter((m) => m.organizationId === viewer.orgId);
  const proposals = db.proposals.filter((p) => p.organizationId === viewer.orgId);

  return {
    activeUnits: units.filter((u) => u.status === "active").length,
    inactiveUnits: units.filter((u) => u.status === "inactive").length,
    openMotions: motions.filter((m) => m.status === "OPEN").length,
    openProposals: proposals.filter((p) => p.status === "open").length,
    sealFailedMotions: motions
      .filter((m) => m.status === "SEAL_FAILED")
      .map((m) => toMotionSummary(viewer, m)),
    actionLog: db.adminLog
      .filter((l) => l.organizationId === viewer.orgId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 8),
  };
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function getSettings(viewer: AuthIdentity): AccountSettings {
  const account = db.accounts.find((a) => a.id === viewer.userId);
  if (!account) throw new ApiError(404, "Account not found.");
  return {
    name: account.name,
    email: account.email,
    authProvider: account.authProvider,
    twoFactorEnabled: account.twoFactorEnabled,
  };
}

export function updateProfile(viewer: AuthIdentity, name: string): AccountSettings {
  const account = db.accounts.find((a) => a.id === viewer.userId);
  if (!account) throw new ApiError(404, "Account not found.");
  account.name = name;
  return getSettings(viewer);
}

/** Clause options for the create-motion form. */
export function listActiveClauseOptions(
  viewer: AuthIdentity,
): { id: string; label: string }[] {
  return db.clauses
    .filter((c) => c.organizationId === viewer.orgId && c.status === "active")
    .sort((a, b) => compareClauseNumber(a.clauseNumber, b.clauseNumber))
    .map((c) => ({ id: c.id, label: `${c.clauseNumber} — ${c.title}` }));
}
