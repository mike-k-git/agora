/**
 * Demo dataset for the MVP. Mirrors the record shapes described in the RFC
 * schema notes so that swapping this out for the real backend is a matter of
 * replacing the store accessors, not the API surface.
 *
 * Timestamps are generated relative to server start so the demo always looks
 * live regardless of when it is presented.
 *
 * Every record that belongs to a building carries `organizationId`. An account
 * can belong to several buildings, with a different role — and different
 * administrator rights — in each.
 */

import type {
  ClauseStatus,
  MotionStatus,
  MotionType,
  ProposalStatus,
  Reaction,
  UnitStatus,
  VoteChoice,
} from "@/lib/api/types";

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

/** ISO timestamp `days` from server start. Negative = past. */
export function at(days: number, hour = 9): string {
  const d = new Date(NOW + days * DAY);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

/* ------------------------------------------------------------------ */
/* Organizations — one organization is one building                    */
/* ------------------------------------------------------------------ */

export type OrganizationRecord = {
  id: string;
  name: string;
  /**
   * Nullable because the column upstream is. A building recorded without a
   * street is still a building; Building 3 is seeded that way so the switcher's
   * handling of a missing address has something to render.
   */
  address: string | null;
  /** Set once an administrator has asked for the building to be deleted. */
  scheduledDeletionAt?: string | null;
};

export const BUILDING_1 = "org-1";
export const BUILDING_2 = "org-2";
export const BUILDING_3 = "org-3";

export const organizations: OrganizationRecord[] = [
  { id: BUILDING_1, name: "Building 1", address: "14 North Street" },
  { id: BUILDING_2, name: "Building 2", address: "7 Harbour Lane" },
  // Small building, deliberately sparser than the other two: it is where the
  // demo administrator holds no rights at all, and several screens legitimately
  // have nothing to show.
  { id: BUILDING_3, name: "Building 3", address: null },
];

/* ------------------------------------------------------------------ */
/* Accounts                                                            */
/* ------------------------------------------------------------------ */

export type AccountRecord = {
  id: string;
  name: string;
  email: string;
  /** Plain text on purpose — this is a demo fixture, never a real credential. */
  password: string;
  authProvider: "password" | "oauth";
  twoFactorEnabled: boolean;
  /** Set once someone edits their name, as in Core. Absent until then. */
  firstName?: string;
  lastName?: string;
};

export const accounts: AccountRecord[] = [
  {
    id: "a-marta",
    name: "Marta Ruiz",
    email: "admin@agora.test",
    password: "demo1234",
    authProvider: "password",
    twoFactorEnabled: true,
  },
  {
    id: "a-alex",
    name: "Alex Mercer",
    email: "owner@agora.test",
    password: "demo1234",
    authProvider: "password",
    twoFactorEnabled: false,
  },
  {
    id: "a-sofia",
    name: "Sofia Marín",
    email: "tenant@agora.test",
    password: "demo1234",
    authProvider: "password",
    twoFactorEnabled: false,
  },
  // The several-units case, and the reason he signs in rather than only
  // appearing in the directory: Marc holds two units in the same building, so
  // he is the only account that exercises a switcher entry with more than one
  // unit and a vote that produces more than one ballot.
  {
    id: "a-marc",
    name: "Marc Oliva",
    email: "marc@agora.test",
    password: "demo1234",
    authProvider: "password",
    twoFactorEnabled: false,
  },
  // Directory-only accounts: they appear as owners/tenants but never log in.
  // Belongs to no building, so the demo can reach the welcome page.
  {
    id: "a-newcomer",
    name: "Noa Newcomer",
    email: "newcomer@agora.test",
    password: "demo1234",
    authProvider: "password",
    twoFactorEnabled: false,
  },
  { id: "a-elena", name: "Elena Ferrer", email: "elena@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-pau", name: "Pau Serra", email: "pau@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-nadia", name: "Nadia Haddad", email: "nadia@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-irene", name: "Irene Colom", email: "irene@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-joan", name: "Joan Vidal", email: "joan@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-tomas", name: "Tomás Rey", email: "tomas@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-nuria", name: "Núria Bosch", email: "nuria@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-oriol", name: "Oriol Camps", email: "oriol@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-lena", name: "Lena Prat", email: "lena@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  // ---- Building 3 ----
  { id: "a-ivan", name: "Ivan Petrov", email: "ivan@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-hana", name: "Hana Kovac", email: "hana@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
  { id: "a-omar", name: "Omar Diallo", email: "omar@agora.test", password: "demo1234", authProvider: "password", twoFactorEnabled: false },
];

/* ------------------------------------------------------------------ */
/* Organization requests                                               */
/* ------------------------------------------------------------------ */

/** The whole Core DTO, so the demo store answers no less and no more than it. */
export type OrganizationRequestRecord = {
  id: string;
  requesterUserId: string;
  organizationName: string;
  address: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

/* ------------------------------------------------------------------ */
/* Memberships — which account belongs to which building               */
/* ------------------------------------------------------------------ */

export type MembershipRecord = {
  accountId: string;
  organizationId: string;
  /** Administrator rights are per building, never global. */
  isAdmin: boolean;
};

export const memberships: MembershipRecord[] = [
  // Marta is the multi-tenure case the app has to get right: she owns a unit in
  // two buildings and rents in a third, and she administers exactly one of them.
  // Switching buildings as her makes the Admin section — and her right to vote
  // on owner motions — appear and disappear.
  //
  //   Building 1 · owner 2A · administrator
  //   Building 2 · owner 1A · ordinary resident
  //   Building 3 · tenant 1B · ordinary resident, no owner vote
  { accountId: "a-marta", organizationId: BUILDING_1, isAdmin: true },
  { accountId: "a-marta", organizationId: BUILDING_2, isAdmin: false },
  { accountId: "a-marta", organizationId: BUILDING_3, isAdmin: false },

  // Alex owns a unit in Building 1 and rents one in Building 2 — his role changes
  // with the building, and so does which motions he may vote on.
  { accountId: "a-alex", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-alex", organizationId: BUILDING_2, isAdmin: false },

  // Sofia belongs to a single building — the switcher has nothing to offer her.
  { accountId: "a-sofia", organizationId: BUILDING_1, isAdmin: false },

  { accountId: "a-elena", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-marc", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-pau", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-nadia", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-irene", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-joan", organizationId: BUILDING_1, isAdmin: false },
  { accountId: "a-tomas", organizationId: BUILDING_1, isAdmin: false },

  { accountId: "a-nuria", organizationId: BUILDING_2, isAdmin: false },
  { accountId: "a-oriol", organizationId: BUILDING_2, isAdmin: true },
  { accountId: "a-lena", organizationId: BUILDING_2, isAdmin: false },

  { accountId: "a-ivan", organizationId: BUILDING_3, isAdmin: true },
  { accountId: "a-hana", organizationId: BUILDING_3, isAdmin: false },
  { accountId: "a-omar", organizationId: BUILDING_3, isAdmin: false },
];

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

export type UnitRecord = {
  id: string;
  organizationId: string;
  unitNumber: string;
  ownerAccountId: string | null;
  tenantAccountId: string | null;
  status: UnitStatus;
  /** Participation quota. Total across active units of a building is 100. */
  weight: number;
};

export const units: UnitRecord[] = [
  // ---- Building 1 ----
  { id: "u-1", organizationId: BUILDING_1, unitNumber: "1A", ownerAccountId: "a-elena", tenantAccountId: "a-sofia", status: "active", weight: 8 },
  { id: "u-2", organizationId: BUILDING_1, unitNumber: "1B", ownerAccountId: "a-marc", tenantAccountId: null, status: "active", weight: 8 },
  { id: "u-3", organizationId: BUILDING_1, unitNumber: "2A", ownerAccountId: "a-marta", tenantAccountId: null, status: "active", weight: 12 },
  { id: "u-4", organizationId: BUILDING_1, unitNumber: "2B", ownerAccountId: "a-pau", tenantAccountId: "a-nadia", status: "active", weight: 12 },
  // Marc is the several-units-in-one-building case: he owns 1B and rents 3A,
  // both in Building 1. On an owner vote he holds one ballot, on a tenant vote
  // two — 3A as its tenant, 1B as the owner of a unit with no tenant in it.
  // Without him nothing in the demo exercises a person with more than one unit.
  { id: "u-5", organizationId: BUILDING_1, unitNumber: "3A", ownerAccountId: "a-irene", tenantAccountId: "a-marc", status: "active", weight: 14 },
  { id: "u-6", organizationId: BUILDING_1, unitNumber: "3B", ownerAccountId: "a-alex", tenantAccountId: null, status: "active", weight: 14 },
  { id: "u-7", organizationId: BUILDING_1, unitNumber: "4A", ownerAccountId: "a-joan", tenantAccountId: "a-tomas", status: "active", weight: 16 },
  { id: "u-8", organizationId: BUILDING_1, unitNumber: "4B", ownerAccountId: null, tenantAccountId: null, status: "inactive", weight: 16 },

  // ---- Building 2 ----
  { id: "v-1", organizationId: BUILDING_2, unitNumber: "1A", ownerAccountId: "a-marta", tenantAccountId: null, status: "active", weight: 22 },
  { id: "v-2", organizationId: BUILDING_2, unitNumber: "1B", ownerAccountId: "a-nuria", tenantAccountId: "a-alex", status: "active", weight: 22 },
  { id: "v-3", organizationId: BUILDING_2, unitNumber: "2A", ownerAccountId: "a-oriol", tenantAccountId: null, status: "active", weight: 28 },
  { id: "v-4", organizationId: BUILDING_2, unitNumber: "2B", ownerAccountId: "a-lena", tenantAccountId: null, status: "active", weight: 28 },

  // ---- Building 3 ----
  // Marta rents w-2 rather than owning it: on OWNER_VOTING motions the ballot
  // belongs to Hana, so Marta sees the motion but cannot cast a vote.
  { id: "w-1", organizationId: BUILDING_3, unitNumber: "1A", ownerAccountId: "a-ivan", tenantAccountId: null, status: "active", weight: 30 },
  { id: "w-2", organizationId: BUILDING_3, unitNumber: "1B", ownerAccountId: "a-hana", tenantAccountId: "a-marta", status: "active", weight: 30 },
  { id: "w-3", organizationId: BUILDING_3, unitNumber: "2A", ownerAccountId: "a-omar", tenantAccountId: null, status: "active", weight: 40 },
];

/* ------------------------------------------------------------------ */
/* Invitations                                                         */
/* ------------------------------------------------------------------ */

/**
 * An invitation to a unit, waiting to be accepted.
 *
 * The demo keeps the whole token rather than a hash of it, because there is
 * nothing here to protect: the store lives in one process, resets on restart,
 * and its accounts are printed on the sign-in page. Core hashes it, and the
 * shape of the flow is the same either way.
 */
export type InviteRecord = {
  id: string;
  organizationId: string;
  unitId: string;
  email: string;
  role: "OWNER" | "TENANT";
  status: "PENDING" | "CLAIMED" | "REVOKED";
  token: string;
  expiresAt: string;
  createdAt: string;
};

export const invites: InviteRecord[] = [
  // 4B is the vacant unit of Building 1, and this is somebody being asked to
  // take it. It exists so the administrator's screen has a waiting invitation
  // to show without one having to be created first.
  {
    id: "i-1",
    organizationId: BUILDING_1,
    unitId: "u-8",
    email: "berta@agora.test",
    role: "OWNER",
    status: "PENDING",
    token: "qX3mJ8vLpR2sT7wY0zA5bC9dE4fG1hI6jK8lM3nO2pQ",
    expiresAt: at(6),
    createdAt: at(-1),
  },
];

/* ------------------------------------------------------------------ */
/* Clauses                                                             */
/* ------------------------------------------------------------------ */

export type ClauseRecord = {
  id: string;
  organizationId: string;
  clauseNumber: string;
  title: string;
  text: string;
  status: ClauseStatus;
  amendsClauseId: string | null;
  createdByMotionId: string | null;
  repealedByMotionId: string | null;
  createdAt: string;
};

export const clauses: ClauseRecord[] = [
  // ---- Building 1 ----
  {
    id: "c-1-1",
    organizationId: BUILDING_1,
    clauseNumber: "1.1",
    title: "Purpose and scope",
    text: "These bylaws govern the use of the building at 14 North Street and bind every owner, tenant and their guests. Where these bylaws are silent, the Horizontal Property Act applies.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-1460),
  },
  {
    id: "c-3-4",
    organizationId: BUILDING_1,
    clauseNumber: "3.4",
    title: "Use of common areas",
    text: "The courtyard, roof terrace and lobby are for the shared use of all residents. No resident may store personal belongings in a common area for more than 24 hours, nor reserve a common area for private use without prior written approval from the administration.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-1460),
  },
  {
    id: "c-4-2-v1",
    organizationId: BUILDING_1,
    clauseNumber: "4.2",
    title: "Quiet hours",
    text: "Noise that is audible from a neighbouring unit is prohibited between 23:00 and 08:00 on weekdays, and between 23:00 and 10:00 on weekends and public holidays.",
    status: "superseded",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-1460),
  },
  {
    id: "c-4-2-v2",
    organizationId: BUILDING_1,
    clauseNumber: "4.2",
    title: "Quiet hours",
    text: "Noise that is audible from a neighbouring unit is prohibited between 22:00 and 08:00 on weekdays, and between 23:00 and 10:00 on weekends and public holidays. Renovation work using power tools is additionally restricted to 09:00–19:00 on weekdays.",
    status: "active",
    amendsClauseId: "c-4-2-v1",
    createdByMotionId: "m-5",
    repealedByMotionId: null,
    createdAt: at(-180),
  },
  {
    id: "c-5-1",
    organizationId: BUILDING_1,
    clauseNumber: "5.1",
    title: "Pets",
    text: "Residents may keep domestic pets provided they are not left unattended in common areas, are kept on a lead in the lobby and courtyard, and do not cause a persistent nuisance to other units.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-1460),
  },
  {
    id: "c-6-3",
    organizationId: BUILDING_1,
    clauseNumber: "6.3",
    title: "Waste separation and collection",
    text: "Household waste must be separated into organic, packaging, paper and glass and deposited in the designated containers in the basement. Bulky items may not be left in the bin room and must be booked for municipal collection by the resident disposing of them.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-1460),
  },
  {
    id: "c-7-1",
    organizationId: BUILDING_1,
    clauseNumber: "7.1",
    title: "Bicycle and stroller storage",
    text: "Bicycles, strollers and similar items may not be stored anywhere on the property outside a resident's own unit, including landings, the courtyard and the bin room.",
    status: "repealed",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: "m-9",
    createdAt: at(-1460),
  },

  // ---- Building 2 ----
  {
    id: "cv-1-1",
    organizationId: BUILDING_2,
    clauseNumber: "1.1",
    title: "Purpose and scope",
    text: "These bylaws govern the use of the building at 7 Harbour Lane. Building 2 is a four-unit building without a resident concierge; all common-area duties are shared between the units in proportion to their quota.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-900),
  },
  {
    id: "cv-2-1",
    organizationId: BUILDING_2,
    clauseNumber: "2.1",
    title: "Stairwell cleaning rota",
    text: "The stairwell and entrance hall are cleaned on a weekly rota, one unit per week in ascending unit order. A unit that cannot take its turn must arrange a swap in advance with another unit.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-900),
  },
  {
    id: "cv-4-1",
    organizationId: BUILDING_2,
    clauseNumber: "4.1",
    title: "Terrace access",
    text: "The rear terrace is common property. It may be used by any resident between 08:00 and 22:00. Furniture left on the terrace is used at the owner's own risk and must be cleared before the winter months.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-900),
  },

  // ---- Building 3 ----
  // Three clauses, no amendment history: a young building whose bylaws have
  // never been changed. The clause detail page shows a single-entry history,
  // which is a state the other two buildings never produce.
  {
    id: "cw-1-1",
    organizationId: BUILDING_3,
    clauseNumber: "1.1",
    title: "Purpose and scope",
    text: "These bylaws govern the use of the building at 31 Willow Road and bind every owner, tenant and their guests. The building has three units and no common budget beyond the shared utilities account.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-320),
  },
  {
    id: "cw-2-1",
    organizationId: BUILDING_3,
    clauseNumber: "2.1",
    title: "Waste separation",
    text: "Household waste must be separated into the four containers in the entrance recess. Bulky items are the responsibility of the unit disposing of them and may not be left in common areas for longer than 24 hours.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-320),
  },
  {
    id: "cw-3-1",
    organizationId: BUILDING_3,
    clauseNumber: "3.1",
    title: "Shared utilities account",
    text: "Water and stairwell electricity are billed to a shared account and split by unit quota. Statements are circulated quarterly and any unit may request the underlying invoices.",
    status: "active",
    amendsClauseId: null,
    createdByMotionId: null,
    repealedByMotionId: null,
    createdAt: at(-320),
  },
];

/* ------------------------------------------------------------------ */
/* Motions                                                             */
/* ------------------------------------------------------------------ */

export type DecisionRecord = {
  yesWeight: number;
  noWeight: number;
  abstainWeight: number;
  totalEligibleWeight: number;
  participatedWeight: number;
  quorumMet: boolean;
  sealedAt: string;
  anchoredTx: string | null;
};

/**
 * What a motion would do to the bylaws if it passes.
 *
 * Every change to the rulebook is one of these three shapes, and every one of
 * them arrives as a motion — there is no path that edits a clause directly.
 * That is the product's central promise: behind any rule, a vote.
 */
export type MotionAmendmentRecord =
  | { kind: "amend"; clauseId: string; proposedText: string }
  | { kind: "repeal"; clauseId: string }
  | { kind: "new"; clauseNumber: string; title: string; proposedText: string };

export type MotionRecord = {
  id: string;
  organizationId: string;
  title: string;
  description: string;
  choiceMeaning: { yes: string; no: string; abstain: string };
  motionType: MotionType;
  status: MotionStatus;
  quorumThreshold: number;
  /** Core's ratio string, set by the draft flow. Older records mean "0.5000". */
  passingThreshold?: string;
  /** Set by the draft flow. Older records fall back to their opening time. */
  createdAt?: string;
  updatedAt?: string;
  publishedAt: string | null;
  opensAt: string;
  closesAt: string;
  /** The change to the bylaws this motion would make, if any. */
  amendment: MotionAmendmentRecord | null;
  attachment: { name: string; sizeLabel: string } | null;
  cancellationReason: string | null;
  decision: DecisionRecord | null;
};

export const motions: MotionRecord[] = [
  {
    id: "m-1",
    organizationId: BUILDING_1,
    title: "Install a secure bike storage rack in the courtyard",
    description:
      "Following the repeal of clause 7.1, the administration proposes installing a covered, key-access bike rack for 24 bicycles in the north corner of the courtyard. The quoted cost is €4,200, funded from the existing common reserve — no extra contribution is required from any unit.",
    choiceMeaning: {
      yes: "The rack is ordered and installed within 60 days, funded from the common reserve.",
      no: "No rack is installed and bicycles continue to be stored inside units.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "OPEN",
    quorumThreshold: 50,
    publishedAt: at(-6),
    opensAt: at(-2),
    closesAt: at(3, 20),
    amendment: null,
    attachment: { name: "bike-rack-quote.pdf", sizeLabel: "218 KB" },
    cancellationReason: null,
    decision: null,
  },
  {
    id: "m-2",
    organizationId: BUILDING_1,
    title: "Amend clause 4.2 — extend weekday quiet hours to 21:30",
    description:
      "Three units have reported repeated late-evening noise from renovation work. This motion tightens the weekday quiet period by a further 30 minutes. It does not change the weekend rule, and it does not change the separate restriction on power tools.",
    choiceMeaning: {
      yes: "Clause 4.2 is amended to the proposed wording on the day the motion is sealed.",
      no: "Clause 4.2 keeps its current wording.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "OPEN",
    quorumThreshold: 66,
    publishedAt: at(-5),
    opensAt: at(-1),
    closesAt: at(5, 20),
    amendment: {
      kind: "amend",
      clauseId: "c-4-2-v2",
      proposedText: "Noise that is audible from a neighbouring unit is prohibited between 21:30 and 08:00 on weekdays, and between 23:00 and 10:00 on weekends and public holidays. Renovation work using power tools is additionally restricted to 09:00–19:00 on weekdays.",
    },
    attachment: null,
    cancellationReason: null,
    decision: null,
  },
  {
    id: "m-3",
    organizationId: BUILDING_1,
    title: "Replace the lobby intercom with a video entry system",
    description:
      "The current intercom has failed twice this year and spare parts are no longer manufactured. Two quotes were collected; the selected supplier offers a 5-year parts-and-labour warranty. Voting opens in two days.",
    choiceMeaning: {
      yes: "The video entry system is ordered at the quoted €9,800, spread over the next two quarterly contributions.",
      no: "The existing intercom is repaired ad hoc for as long as parts can be sourced.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "PUBLISHED",
    quorumThreshold: 50,
    publishedAt: at(-1),
    opensAt: at(2),
    closesAt: at(9, 20),
    amendment: null,
    attachment: { name: "intercom-quotes.pdf", sizeLabel: "643 KB" },
    cancellationReason: null,
    decision: null,
  },
  {
    id: "m-4",
    organizationId: BUILDING_1,
    title: "Approve the 2026 façade renovation budget (€148,000)",
    description:
      "The street-facing façade requires structural repair to the balcony slabs. The budget covers scaffolding, concrete repair, waterproofing and repainting, financed over 24 months.",
    choiceMeaning: {
      yes: "The budget is approved and the contract is signed with the selected contractor.",
      no: "The works are postponed and a new tender is opened next year.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "CLOSED_YES",
    quorumThreshold: 66,
    publishedAt: at(-40),
    opensAt: at(-32),
    closesAt: at(-20, 20),
    amendment: null,
    attachment: { name: "facade-tender-summary.pdf", sizeLabel: "1.2 MB" },
    cancellationReason: null,
    decision: {
      yesWeight: 54,
      noWeight: 18,
      abstainWeight: 6,
      totalEligibleWeight: 84,
      participatedWeight: 78,
      quorumMet: true,
      sealedAt: at(-20, 21),
      anchoredTx: "0x7f3a…c19e",
    },
  },
  {
    id: "m-5",
    organizationId: BUILDING_1,
    title: "Extend weekday quiet hours to 22:00",
    description:
      "Amends clause 4.2 to bring the weekday quiet period forward by one hour and adds an explicit restriction on power-tool renovation work.",
    choiceMeaning: {
      yes: "Clause 4.2 is amended to the proposed wording.",
      no: "Clause 4.2 keeps its current wording.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "CLOSED_YES",
    quorumThreshold: 66,
    publishedAt: at(-200),
    opensAt: at(-192),
    closesAt: at(-181, 20),
    amendment: {
      kind: "amend",
      clauseId: "c-4-2-v1",
      proposedText: clauses.find((c) => c.id === "c-4-2-v2")?.text ?? "",
    },
    attachment: null,
    cancellationReason: null,
    decision: {
      yesWeight: 60,
      noWeight: 10,
      abstainWeight: 8,
      totalEligibleWeight: 84,
      participatedWeight: 78,
      quorumMet: true,
      sealedAt: at(-180, 10),
      anchoredTx: "0x21b8…04af",
    },
  },
  {
    id: "m-6",
    organizationId: BUILDING_1,
    title: "Permit short-term tourist rentals in the building",
    description:
      "Proposed by three owners, this motion would have allowed units to be let on a nightly basis subject to a municipal licence and a per-night common-area levy.",
    choiceMeaning: {
      yes: "Short-term tourist rentals become permitted under the stated conditions.",
      no: "Short-term tourist rentals remain prohibited.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "CLOSED_NO",
    quorumThreshold: 66,
    publishedAt: at(-80),
    opensAt: at(-72),
    closesAt: at(-60, 20),
    amendment: null,
    attachment: null,
    cancellationReason: null,
    decision: {
      yesWeight: 22,
      noWeight: 48,
      abstainWeight: 8,
      totalEligibleWeight: 84,
      participatedWeight: 78,
      quorumMet: true,
      sealedAt: at(-60, 21),
      anchoredTx: "0x9c04…7d12",
    },
  },
  {
    id: "m-7",
    organizationId: BUILDING_1,
    title: "Change the cleaning contractor",
    description:
      "Proposed switch of the common-area cleaning contract to a new supplier from the start of next quarter.",
    choiceMeaning: {
      yes: "The contract is transferred to the new supplier.",
      no: "The current supplier is retained.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "CANCELLED_BY_ADMIN",
    quorumThreshold: 50,
    publishedAt: at(-30),
    opensAt: at(-24),
    closesAt: at(-14, 20),
    amendment: null,
    attachment: null,
    cancellationReason:
      "The quoted price excluded the roof terrace, which materially changes the comparison. A corrected motion will be published once a like-for-like quote is available.",
    decision: null,
  },
  {
    id: "m-8",
    organizationId: BUILDING_1,
    title: "Adopt a shared parcel-locker service in the lobby",
    description:
      "Installation of a 20-slot parcel locker operated by a third-party provider at no cost to the community, funded by a per-parcel fee paid by the recipient.",
    choiceMeaning: {
      yes: "The locker is installed under the provider's standard agreement.",
      no: "No locker is installed.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "SEAL_FAILED",
    quorumThreshold: 50,
    publishedAt: at(-16),
    opensAt: at(-10),
    closesAt: at(-1, 20),
    amendment: null,
    attachment: null,
    cancellationReason: null,
    decision: null,
  },
  {
    id: "m-9",
    organizationId: BUILDING_1,
    title: "Repeal clause 7.1 — bicycle and stroller storage prohibition",
    description:
      "Repeals the blanket prohibition on storing bicycles and strollers outside a unit, so that a shared storage solution can be proposed separately.",
    choiceMeaning: {
      yes: "Clause 7.1 is repealed.",
      no: "Clause 7.1 remains in force.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "CLOSED_YES",
    quorumThreshold: 66,
    publishedAt: at(-200),
    opensAt: at(-192),
    closesAt: at(-181, 20),
    amendment: { kind: "repeal", clauseId: "c-7-1" },
    attachment: null,
    cancellationReason: null,
    decision: {
      yesWeight: 58,
      noWeight: 14,
      abstainWeight: 6,
      totalEligibleWeight: 84,
      participatedWeight: 78,
      quorumMet: true,
      sealedAt: at(-180, 11),
      anchoredTx: "0x4e77…8b30",
    },
  },

  // ---- Building 2 ----
  {
    id: "mv-1",
    organizationId: BUILDING_2,
    title: "Replace the entrance door lock with a keypad",
    description:
      "The entrance lock has been rekeyed twice after lost keys. A keypad with per-unit codes removes the cost of rekeying and lets each unit issue a temporary code to visitors. Quoted at €780 including installation.",
    choiceMeaning: {
      yes: "The keypad is installed and each unit receives its own code.",
      no: "The existing key lock is kept.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "OPEN",
    quorumThreshold: 50,
    publishedAt: at(-4),
    opensAt: at(-1),
    closesAt: at(6, 20),
    amendment: null,
    attachment: null,
    cancellationReason: null,
    decision: null,
  },
  {
    id: "mv-2",
    organizationId: BUILDING_2,
    title: "Amend clause 4.1 — extend terrace access to 23:00 in summer",
    description:
      "Two units asked to use the terrace later during July and August. This motion extends the permitted window to 23:00 for those two months only; the rest of the year is unchanged.",
    choiceMeaning: {
      yes: "Clause 4.1 is amended to the proposed wording.",
      no: "Clause 4.1 keeps its current wording.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "OPEN",
    quorumThreshold: 66,
    publishedAt: at(-3),
    opensAt: at(-1),
    closesAt: at(8, 20),
    amendment: {
      kind: "amend",
      clauseId: "cv-4-1",
      proposedText: "The rear terrace is common property. It may be used by any resident between 08:00 and 22:00, extended to 23:00 during July and August. Furniture left on the terrace is used at the owner's own risk and must be cleared before the winter months.",
    },
    attachment: null,
    cancellationReason: null,
    decision: null,
  },
  {
    id: "mv-3",
    organizationId: BUILDING_2,
    title: "Repair the rear terrace waterproofing",
    description:
      "Water ingress into unit 2A was traced to the terrace membrane. The works were quoted at €6,400 and financed from the reserve.",
    choiceMeaning: {
      yes: "The repair is commissioned immediately.",
      no: "The repair is deferred and a second opinion is sought.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "CLOSED_YES",
    quorumThreshold: 66,
    publishedAt: at(-120),
    opensAt: at(-112),
    closesAt: at(-100, 20),
    amendment: null,
    attachment: { name: "terrace-survey.pdf", sizeLabel: "894 KB" },
    cancellationReason: null,
    decision: {
      yesWeight: 78,
      noWeight: 0,
      abstainWeight: 22,
      totalEligibleWeight: 100,
      participatedWeight: 100,
      quorumMet: true,
      sealedAt: at(-100, 21),
      anchoredTx: "0xbb51…3ae7",
    },
  },

  // ---- Building 3 ----
  // One tenant vote Marta can cast and one owner vote she cannot: the pair is
  // what makes "the same account has different rights per building" visible on
  // a single screen.
  {
    id: "mw-1",
    organizationId: BUILDING_3,
    title: "Fit a coded lock on the bin recess",
    description:
      "The entrance recess is accessible from the street and neighbouring households have been using our containers. A coded lock costs €180 fitted, taken from the shared utilities account.",
    choiceMeaning: {
      yes: "A coded lock is fitted and the code is circulated to all three units.",
      no: "The recess stays open and the containers are moved inside at night.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "OPEN",
    quorumThreshold: 50,
    publishedAt: at(-4),
    opensAt: at(-1),
    closesAt: at(6, 20),
    amendment: null,
    attachment: null,
    cancellationReason: null,
    decision: null,
  },
  {
    id: "mw-2",
    organizationId: BUILDING_3,
    title: "Amend clause 3.1 — move to monthly utility statements",
    description:
      "Quarterly statements make it hard to spot a leak early. This motion moves the shared utilities account to monthly statements circulated to every unit.",
    choiceMeaning: {
      yes: "Clause 3.1 is amended to the proposed wording on the day the motion is sealed.",
      no: "Clause 3.1 keeps its current wording and statements stay quarterly.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "OWNER_VOTING",
    status: "OPEN",
    quorumThreshold: 66,
    publishedAt: at(-3),
    opensAt: at(-1),
    closesAt: at(7, 20),
    amendment: {
      kind: "amend",
      clauseId: "cw-3-1",
      proposedText: "Water and stairwell electricity are billed to a shared account and split by unit quota. Statements are circulated monthly and any unit may request the underlying invoices.",
    },
    attachment: null,
    cancellationReason: null,
    decision: null,
  },
  {
    id: "mw-3",
    organizationId: BUILDING_3,
    title: "Replace the entrance light fitting",
    description:
      "The entrance fitting has been out since the storm. Replacing it with an LED unit costs €95 including fitting.",
    choiceMeaning: {
      yes: "The fitting is replaced within two weeks.",
      no: "The existing fitting is repaired instead.",
      abstain: "Your unit is counted toward quorum but does not influence the outcome.",
    },
    motionType: "TENANT_VOTING",
    status: "CLOSED_YES",
    quorumThreshold: 50,
    publishedAt: at(-60),
    opensAt: at(-54),
    closesAt: at(-47, 20),
    amendment: null,
    attachment: null,
    cancellationReason: null,
    decision: {
      yesWeight: 70,
      noWeight: 0,
      abstainWeight: 30,
      totalEligibleWeight: 100,
      participatedWeight: 100,
      quorumMet: true,
      sealedAt: at(-47, 21),
      anchoredTx: "0x7c04…91da",
    },
  },
];

/* ------------------------------------------------------------------ */
/* Ballots (append-only — latest row per unit wins)                    */
/* ------------------------------------------------------------------ */

export type BallotRecord = {
  id: string;
  motionId: string;
  unitId: string;
  choice: VoteChoice;
  createdAt: string;
};

export const ballots: BallotRecord[] = [
  // m-1 — open, tenant vote. u-1 / u-3 / u-6 deliberately have not voted yet
  // so the demo user always has something to do.
  { id: "b-1", motionId: "m-1", unitId: "u-2", choice: "YES", createdAt: at(-2, 11) },
  { id: "b-2", motionId: "m-1", unitId: "u-4", choice: "YES", createdAt: at(-2, 14) },
  { id: "b-3", motionId: "m-1", unitId: "u-5", choice: "NO", createdAt: at(-1, 10) },
  { id: "b-4", motionId: "m-1", unitId: "u-7", choice: "YES", createdAt: at(-1, 18) },

  // m-2 — open, owner vote. u-6 (Alex) has voted so "change vote" is demoable.
  { id: "b-5", motionId: "m-2", unitId: "u-1", choice: "YES", createdAt: at(-1, 12) },
  { id: "b-6", motionId: "m-2", unitId: "u-5", choice: "ABSTAIN", createdAt: at(-1, 15) },
  { id: "b-7", motionId: "m-2", unitId: "u-6", choice: "YES", createdAt: at(-1, 16) },
  { id: "b-8", motionId: "m-2", unitId: "u-7", choice: "NO", createdAt: at(0, 8) },

  // m-8 — closed but seal failed; ballots exist and the tally is recomputable.
  { id: "b-9", motionId: "m-8", unitId: "u-1", choice: "YES", createdAt: at(-8) },
  { id: "b-10", motionId: "m-8", unitId: "u-2", choice: "YES", createdAt: at(-8) },
  { id: "b-11", motionId: "m-8", unitId: "u-4", choice: "ABSTAIN", createdAt: at(-7) },
  { id: "b-12", motionId: "m-8", unitId: "u-6", choice: "YES", createdAt: at(-6) },
  { id: "b-13", motionId: "m-8", unitId: "u-7", choice: "NO", createdAt: at(-5) },

  // Sealed Building 1 motions — participation history for the resident directory.
  ...(["m-4", "m-5", "m-6", "m-9"] as const).flatMap((motionId, m) =>
    (["u-1", "u-2", "u-3", "u-4", "u-5", "u-7"] as const).map((unitId, i) => ({
      id: `b-seal-${m}-${i}`,
      motionId,
      unitId,
      choice: (i % 4 === 3 ? "ABSTAIN" : i % 3 === 2 ? "NO" : "YES") as VoteChoice,
      createdAt: at(-190 + m * 30),
    })),
  ),
  // u-6 skipped m-6 on purpose so "did not participate" has a real example.
  { id: "b-seal-0-6", motionId: "m-4", unitId: "u-6", choice: "YES", createdAt: at(-25) },
  { id: "b-seal-1-6", motionId: "m-5", unitId: "u-6", choice: "YES", createdAt: at(-185) },
  { id: "b-seal-3-6", motionId: "m-9", unitId: "u-6", choice: "ABSTAIN", createdAt: at(-185) },

  // ---- Building 2 ----
  // mv-1 — open tenant vote. v-2 (Alex rents there) has not voted yet.
  { id: "bv-1", motionId: "mv-1", unitId: "v-1", choice: "YES", createdAt: at(-1, 10) },
  { id: "bv-2", motionId: "mv-1", unitId: "v-3", choice: "YES", createdAt: at(-1, 13) },

  // mv-2 — open owner vote. Alex is a tenant here, so he is not eligible.
  { id: "bv-3", motionId: "mv-2", unitId: "v-3", choice: "YES", createdAt: at(-1, 14) },
  { id: "bv-4", motionId: "mv-2", unitId: "v-4", choice: "NO", createdAt: at(0, 9) },

  // mv-3 — sealed.
  { id: "bv-5", motionId: "mv-3", unitId: "v-1", choice: "YES", createdAt: at(-105) },
  { id: "bv-6", motionId: "mv-3", unitId: "v-2", choice: "ABSTAIN", createdAt: at(-105) },
  { id: "bv-7", motionId: "mv-3", unitId: "v-3", choice: "YES", createdAt: at(-104) },
  { id: "bv-8", motionId: "mv-3", unitId: "v-4", choice: "YES", createdAt: at(-103) },

  // ---- Building 3 ----
  // mw-1 — open tenant vote. w-2 (Marta rents there) has not voted yet, so the
  // demo administrator always has one ballot waiting in the building where she
  // holds no rights.
  { id: "bw-1", motionId: "mw-1", unitId: "w-1", choice: "YES", createdAt: at(-1, 11) },

  // mw-2 — open owner vote. Marta is a tenant here; the w-2 ballot belongs to
  // Hana, who has not cast it.
  { id: "bw-2", motionId: "mw-2", unitId: "w-1", choice: "YES", createdAt: at(-1, 12) },
  { id: "bw-3", motionId: "mw-2", unitId: "w-3", choice: "ABSTAIN", createdAt: at(0, 9) },

  // mw-3 — sealed.
  { id: "bw-4", motionId: "mw-3", unitId: "w-1", choice: "YES", createdAt: at(-52) },
  { id: "bw-5", motionId: "mw-3", unitId: "w-2", choice: "YES", createdAt: at(-51) },
  { id: "bw-6", motionId: "mw-3", unitId: "w-3", choice: "ABSTAIN", createdAt: at(-50) },
];

/* ------------------------------------------------------------------ */
/* Proposals                                                           */
/* ------------------------------------------------------------------ */

export type ProposalRecord = {
  id: string;
  organizationId: string;
  title: string;
  body: string;
  status: ProposalStatus;
  submittedByUnitId: string;
  createdAt: string;
  archiveReason: string | null;
  archivedAt: string | null;
};

export const proposals: ProposalRecord[] = [
  // ---- Building 1 ----
  {
    id: "p-1",
    organizationId: BUILDING_1,
    title: "Add EV charging points in the garage",
    body: "Four of us now drive electric and charge from domestic sockets on extension leads, which the insurer has flagged as a fire risk. I propose we ask for quotes for four wall boxes on a shared submeter, billed per kWh to the units that use them.",
    status: "open",
    submittedByUnitId: "u-4",
    createdAt: at(-12),
    archiveReason: null,
    archivedAt: null,
  },
  {
    id: "p-2",
    organizationId: BUILDING_1,
    title: "Convert the unused basement storage room into a coworking corner",
    body: "The room next to the bin store has been empty since the boiler was replaced. Two desks, a table and decent lighting would cost very little and several residents work from home.",
    status: "open",
    submittedByUnitId: "u-6",
    createdAt: at(-9),
    archiveReason: null,
    archivedAt: null,
  },
  {
    id: "p-3",
    organizationId: BUILDING_1,
    title: "Plant shade trees along the courtyard wall",
    body: "The courtyard is unusable from June to September. Three semi-mature trees along the south wall would make it usable again and reduce the heat load on the first-floor units.",
    status: "open",
    submittedByUnitId: "u-1",
    createdAt: at(-6),
    archiveReason: null,
    archivedAt: null,
  },
  {
    id: "p-4",
    organizationId: BUILDING_1,
    title: "Switch the stairwell lighting to motion sensors",
    body: "The stairwell lights currently run on a timer that is either too short or left on all night. Motion sensors would pay for themselves within two years.",
    status: "open",
    submittedByUnitId: "u-5",
    createdAt: at(-3),
    archiveReason: null,
    archivedAt: null,
  },
  {
    id: "p-5",
    organizationId: BUILDING_1,
    title: "Rent the roof terrace out for private events",
    body: "We could generate income for the community by letting the roof terrace on weekends.",
    status: "archived",
    submittedByUnitId: "u-7",
    createdAt: at(-45),
    archiveReason:
      "Letting a common area to non-residents would breach clause 3.4 and the building's insurance policy. A bylaw amendment motion would be required before this could be considered.",
    archivedAt: at(-38),
  },
  {
    id: "p-6",
    organizationId: BUILDING_1,
    title: "Ban all deliveries after 20:00",
    body: "Delivery couriers buzz every unit late at night.",
    status: "archived",
    submittedByUnitId: "u-2",
    createdAt: at(-70),
    archiveReason:
      "The community cannot restrict a resident's private deliveries. The underlying problem — couriers buzzing every unit — is addressed by motion m-3 (video entry system).",
    archivedAt: at(-64),
  },

  // ---- Building 2 ----
  {
    id: "pv-1",
    organizationId: BUILDING_2,
    title: "Put a bench and a table on the rear terrace",
    body: "The terrace is empty and nobody uses it. A weatherproof bench and a small table would cost under 300 euros and make it somewhere people actually sit.",
    status: "open",
    submittedByUnitId: "v-2",
    createdAt: at(-8),
    archiveReason: null,
    archivedAt: null,
  },
  {
    id: "pv-2",
    organizationId: BUILDING_2,
    title: "Share a single waste-collection booking for bulky items",
    body: "Each of us books municipal collection separately. One booking a quarter for the whole building would be simpler and we would stop leaving things in the hall.",
    status: "open",
    submittedByUnitId: "v-4",
    createdAt: at(-2),
    archiveReason: null,
    archivedAt: null,
  },

  // ---- Building 3 ----
  // One open proposal and nothing archived, so the archived tab here is a
  // genuine empty state rather than a screen that always has content.
  {
    id: "pw-1",
    organizationId: BUILDING_3,
    title: "Put a doormat and a shoe rack in the entrance",
    body: "Half the hallway grit comes in on shoes. A rack by the door costs almost nothing and would cut the cleaning we all share.",
    status: "open",
    submittedByUnitId: "w-2",
    createdAt: at(-5),
    archiveReason: null,
    archivedAt: null,
  },
];

export type ReactionRecord = {
  proposalId: string;
  unitId: string;
  reaction: Reaction;
};

export const reactions: ReactionRecord[] = [
  { proposalId: "p-1", unitId: "u-1", reaction: "up" },
  { proposalId: "p-1", unitId: "u-2", reaction: "up" },
  { proposalId: "p-1", unitId: "u-3", reaction: "up" },
  { proposalId: "p-1", unitId: "u-5", reaction: "up" },
  { proposalId: "p-1", unitId: "u-7", reaction: "up" },
  { proposalId: "p-1", unitId: "u-4", reaction: "up" },

  { proposalId: "p-2", unitId: "u-1", reaction: "up" },
  { proposalId: "p-2", unitId: "u-4", reaction: "up" },
  { proposalId: "p-2", unitId: "u-5", reaction: "up" },
  { proposalId: "p-2", unitId: "u-7", reaction: "down" },

  { proposalId: "p-3", unitId: "u-2", reaction: "up" },
  { proposalId: "p-3", unitId: "u-4", reaction: "up" },
  { proposalId: "p-3", unitId: "u-5", reaction: "down" },
  { proposalId: "p-3", unitId: "u-6", reaction: "up" },

  { proposalId: "p-4", unitId: "u-1", reaction: "down" },
  { proposalId: "p-4", unitId: "u-2", reaction: "up" },
  { proposalId: "p-4", unitId: "u-7", reaction: "down" },

  { proposalId: "pv-1", unitId: "v-1", reaction: "up" },
  { proposalId: "pv-1", unitId: "v-3", reaction: "up" },
  { proposalId: "pv-2", unitId: "v-1", reaction: "up" },
  { proposalId: "pv-2", unitId: "v-3", reaction: "down" },

  // w-2 is Marta's unit and deliberately has no reaction, so the reaction
  // buttons start in their untouched state when she switches to Building 3.
  { proposalId: "pw-1", unitId: "w-1", reaction: "up" },
  { proposalId: "pw-1", unitId: "w-3", reaction: "up" },
];

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export type NotificationRecord = {
  id: string;
  organizationId: string;
  /** null = broadcast to every unit in the organization. */
  recipientUnitId: string | null;
  type: import("@/lib/api/types").NotificationType;
  title: string;
  body: string;
  href: string | null;
  createdAt: string;
};

export const notifications: NotificationRecord[] = [
  {
    id: "n-1",
    organizationId: BUILDING_1,
    recipientUnitId: null,
    type: "VOTING_OPENED",
    title: "Voting is open: bike storage rack",
    body: "Voting on “Install a secure bike storage rack in the courtyard” is now open and closes in three days.",
    href: "/motions/m-1",
    createdAt: at(-2, 9),
  },
  {
    id: "n-2",
    organizationId: BUILDING_1,
    recipientUnitId: null,
    type: "VOTING_OPENED",
    title: "Voting is open: amend clause 4.2",
    body: "Owner vote on extending weekday quiet hours to 21:30 is now open.",
    href: "/motions/m-2",
    createdAt: at(-1, 9),
  },
  {
    id: "n-3",
    organizationId: BUILDING_1,
    recipientUnitId: null,
    type: "MOTION_PUBLISHED",
    title: "New motion published: lobby video entry system",
    body: "Voting opens in two days. Review the quotes before then.",
    href: "/motions/m-3",
    createdAt: at(-1, 12),
  },
  {
    id: "n-4",
    organizationId: BUILDING_1,
    recipientUnitId: null,
    type: "PROPOSAL_ARCHIVED",
    title: "Proposal archived: rent the roof terrace out for private events",
    body: "Archived because letting a common area to non-residents would breach clause 3.4 and the building's insurance policy.",
    href: "/proposals/p-5",
    createdAt: at(-38),
  },
  {
    id: "n-5",
    organizationId: BUILDING_1,
    recipientUnitId: null,
    type: "MOTION_RESULT",
    title: "Result: façade renovation budget approved",
    body: "Sealed with 54 of 78 participating weights in favour. Quorum was met.",
    href: "/motions/m-4",
    createdAt: at(-20, 21),
  },
  {
    id: "n-6",
    organizationId: BUILDING_1,
    recipientUnitId: null,
    type: "UNIT_LIST_CHANGED",
    title: "Unit list updated",
    body: "Unit 4B was marked inactive pending the completion of its sale.",
    href: "/units",
    createdAt: at(-27),
  },
  {
    id: "n-7",
    organizationId: BUILDING_1,
    recipientUnitId: "u-6",
    type: "VOTING_CLOSING_SOON",
    title: "Closing soon: bike storage rack",
    body: "Your unit has not voted yet. Voting closes in three days.",
    href: "/motions/m-1",
    createdAt: at(0, 8),
  },

  // ---- Building 2 ----
  {
    id: "nv-1",
    organizationId: BUILDING_2,
    recipientUnitId: null,
    type: "VOTING_OPENED",
    title: "Voting is open: entrance keypad",
    body: "Voting on replacing the entrance lock with a keypad is now open.",
    href: "/motions/mv-1",
    createdAt: at(-1, 9),
  },
  {
    id: "nv-2",
    organizationId: BUILDING_2,
    recipientUnitId: null,
    type: "VOTING_OPENED",
    title: "Voting is open: amend clause 4.1",
    body: "Owner vote on extending summer terrace access to 23:00 is now open.",
    href: "/motions/mv-2",
    createdAt: at(-1, 10),
  },
  {
    id: "nv-3",
    organizationId: BUILDING_2,
    recipientUnitId: "v-2",
    type: "VOTING_CLOSING_SOON",
    title: "Closing soon: entrance keypad",
    body: "Your unit has not voted yet. Voting closes in six days.",
    href: "/motions/mv-1",
    createdAt: at(0, 8),
  },

  // ---- Building 3 ----
  {
    id: "nw-1",
    organizationId: BUILDING_3,
    recipientUnitId: null,
    type: "VOTING_OPENED",
    title: "Voting is open: coded lock on the bin recess",
    body: "Voting on fitting a coded lock to the bin recess is now open.",
    href: "/motions/mw-1",
    createdAt: at(-1, 9),
  },
  {
    id: "nw-2",
    organizationId: BUILDING_3,
    recipientUnitId: null,
    type: "MOTION_RESULT",
    title: "Result: entrance light fitting replaced",
    body: "The motion passed with 70% in favour and quorum met.",
    href: "/motions/mw-3",
    createdAt: at(-47, 21),
  },
  {
    id: "nw-3",
    organizationId: BUILDING_3,
    recipientUnitId: "w-2",
    type: "VOTING_CLOSING_SOON",
    title: "Closing soon: coded lock on the bin recess",
    body: "Your unit has not voted yet. Voting closes in six days.",
    href: "/motions/mw-1",
    createdAt: at(0, 8),
  },
];

/** Composite keys `${unitId}:${notificationId}` that have been read. */
/**
 * Keyed by `accountId:notificationId`.
 *
 * Not by unit: an administrator may have no unit in a building and still get
 * its notices, and one person reads their own bell across every building they
 * belong to. Read state is a property of a reader, not of a flat.
 */
export const readNotifications = new Set<string>([
  "a-alex:n-4",
  "a-alex:n-5",
  "a-alex:n-6",
  "a-sofia:n-4",
  "a-sofia:n-5",
  "a-marta:n-4",
  "a-marta:n-5",
  "a-marta:n-6",
  "a-alex:nv-2",
  "a-marta:nw-2",
]);

/* ------------------------------------------------------------------ */
/* Admin action log                                                    */
/* ------------------------------------------------------------------ */

export type AdminLogRecord = {
  id: string;
  organizationId: string;
  actor: string;
  action: string;
  createdAt: string;
};

export const adminLog: AdminLogRecord[] = [
  { id: "l-1", organizationId: BUILDING_1, actor: "Marta Ruiz", action: "Published motion “Replace the lobby intercom with a video entry system”", createdAt: at(-1, 12) },
  { id: "l-2", organizationId: BUILDING_1, actor: "Marta Ruiz", action: "Opened voting on “Amend clause 4.2 — extend weekday quiet hours to 21:30”", createdAt: at(-1, 9) },
  { id: "l-3", organizationId: BUILDING_1, actor: "Marta Ruiz", action: "Opened voting on “Install a secure bike storage rack in the courtyard”", createdAt: at(-2, 9) },
  { id: "l-4", organizationId: BUILDING_1, actor: "Marta Ruiz", action: "Marked unit 4B inactive", createdAt: at(-27) },
  { id: "l-5", organizationId: BUILDING_1, actor: "Marta Ruiz", action: "Archived proposal “Rent the roof terrace out for private events”", createdAt: at(-38) },

  { id: "lv-1", organizationId: BUILDING_2, actor: "Oriol Camps", action: "Opened voting on “Replace the entrance door lock with a keypad”", createdAt: at(-1, 9) },
  { id: "lv-2", organizationId: BUILDING_2, actor: "Oriol Camps", action: "Opened voting on “Amend clause 4.1 — extend terrace access to 23:00 in summer”", createdAt: at(-1, 10) },
  { id: "lv-3", organizationId: BUILDING_2, actor: "Oriol Camps", action: "Re-sealed motion “Repair the rear terrace waterproofing”", createdAt: at(-100, 21) },

  { id: "lw-1", organizationId: BUILDING_3, actor: "Ivan Petrov", action: "Opened voting on “Fit a coded lock on the bin recess”", createdAt: at(-1, 9) },
  { id: "lw-2", organizationId: BUILDING_3, actor: "Ivan Petrov", action: "Opened voting on “Amend clause 3.1 — move to monthly utility statements”", createdAt: at(-1, 10) },
  { id: "lw-3", organizationId: BUILDING_3, actor: "Ivan Petrov", action: "Sealed motion “Replace the entrance light fitting”", createdAt: at(-47, 21) },
];
