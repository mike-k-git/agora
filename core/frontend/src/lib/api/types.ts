// TEMP: written by hand until the backend ships an OpenAPI spec to generate from.
// Do not hand-extend this file with speculative fields — only add what a
// screen actually consumes right now.

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

export type UnitRole = "OWNER" | "TENANT" | null;

/**
 * One building the account belongs to. Role and administrator rights are held
 * per building — being an administrator of one says nothing about another.
 */
export type OrgMembership = {
  orgId: string;
  orgName: string;
  orgAddress: string;
  isAdmin: boolean;
  unitRole: UnitRole;
  /** Unit identifier shown in the UI, e.g. "3B". Null if no unit assigned. */
  unit: string | null;
  unitId: string | null;
};

/**
 * The flat fields describe the **active** building. Everything the app renders
 * is scoped to it, so components read `session.isAdmin` / `session.unit`
 * without caring that other memberships exist.
 */
export type AuthIdentity = {
  userId: string;
  name: string;
  email: string;
  orgId: string;
  orgName: string;
  orgAddress: string;
  isAdmin: boolean;
  unitRole: UnitRole;
  unit: string | null;
  unitId: string | null;
  /** Every building this account belongs to, including the active one. */
  memberships: OrgMembership[];
};

export function isAuthIdentity(payload: unknown): payload is AuthIdentity {
  return (
    typeof payload === "object" &&
    payload !== null &&
    typeof (payload as AuthIdentity).userId === "string" &&
    typeof (payload as AuthIdentity).orgId === "string" &&
    typeof (payload as AuthIdentity).isAdmin === "boolean" &&
    Array.isArray((payload as AuthIdentity).memberships)
  );
}

/* ------------------------------------------------------------------ */
/* Motions                                                             */
/* ------------------------------------------------------------------ */

export type MotionType = "TENANT_VOTING" | "OWNER_VOTING";

export type MotionStatus =
  | "DRAFT"
  | "PUBLISHED"
  | "OPEN"
  | "CLOSED_YES"
  | "CLOSED_NO"
  | "CANCELLED"
  | "SEAL_FAILED";

export type VoteChoice = "YES" | "NO" | "ABSTAIN";

export type MotionSummary = {
  id: string;
  title: string;
  motionType: MotionType;
  status: MotionStatus;
  quorumThreshold: number;
  opensAt: string;
  closesAt: string;
  /** Whether the viewer's unit is on the roster for this motion. */
  isEligible: boolean;
  /** The viewer's own current choice, null if not voted. */
  myVote: VoteChoice | null;
};

export type ClauseDiff = {
  clauseId: string;
  clauseNumber: string;
  currentText: string;
  proposedText: string;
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
  clauseDiff: ClauseDiff | null;
  attachment: { name: string; sizeLabel: string } | null;
  cancellationReason: string | null;
  decision: MotionDecision | null;
};

export type CreateMotionInput = {
  title: string;
  description: string;
  motionType: MotionType;
  quorumThreshold: number;
  opensAt: string;
  closesAt: string;
  clauseId: string | null;
  proposedText: string | null;
};

/* ------------------------------------------------------------------ */
/* Bylaws                                                              */
/* ------------------------------------------------------------------ */

export type ClauseStatus = "active" | "superseded" | "repealed";

export type ClauseSummary = {
  id: string;
  clauseNumber: string;
  title: string;
  text: string;
  status: ClauseStatus;
  lastAmendedAt: string | null;
  /** Motion that produced the current version, if any. */
  sourceMotion: { id: string; title: string } | null;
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
  title: string;
  body: string;
};

/* ------------------------------------------------------------------ */
/* Residents                                                           */
/* ------------------------------------------------------------------ */

export type UnitStatus = "active" | "inactive";

export type UnitSummary = {
  id: string;
  unitNumber: string;
  ownerName: string | null;
  tenantName: string | null;
  status: UnitStatus;
  votingWeight: number;
};

export type UnitParticipation = {
  motionId: string;
  motionTitle: string;
  sealedAt: string | null;
  participated: boolean;
  /** Only populated when the viewer is looking at their own unit. */
  ownChoice: VoteChoice | null;
};

export type UnitDetail = UnitSummary & {
  isOwnUnit: boolean;
  participation: UnitParticipation[];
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
};

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

export type DashboardSummary = {
  identity: {
    name: string;
    unit: string | null;
    unitRole: UnitRole;
    isAdmin: boolean;
    orgName: string;
  };
  activeMotions: MotionSummary[];
  recentNotifications: AppNotification[];
  topProposals: Proposal[];
};

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export type SearchResultType = "bylaw" | "motion" | "resident";

export type SearchResult = {
  id: string;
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
  actor: string;
  action: string;
  createdAt: string;
};

export type AdminOverview = {
  activeUnits: number;
  inactiveUnits: number;
  openMotions: number;
  openProposals: number;
  sealFailedMotions: MotionSummary[];
  actionLog: AdminActionLogEntry[];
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

export type AccountSettings = {
  name: string;
  email: string;
  authProvider: "password" | "oauth";
  twoFactorEnabled: boolean;
};

export type UpdateProfileInput = {
  name: string;
};
