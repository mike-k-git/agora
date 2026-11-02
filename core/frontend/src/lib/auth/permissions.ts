import type { OrgMembership, Panel } from "@/lib/api/types";

/**
 * Who may do what.
 *
 * Deliberately not `server-only`: the server enforces this matrix and the
 * client reads the same one to decide what to render. Two copies of the rules
 * would drift, and a button that appears for an action the server refuses is
 * the worst of both.
 *
 * The matrix is keyed by role rather than by `isAdmin` so that the rules stay
 * readable as roles are added, and so the answer to "why is this button
 * missing" is one lookup rather than a chain of conditionals.
 */

export type Role = "resident" | "admin" | "superuser";

export type Capability =
  /* Motions */
  | "motion:view"
  | "motion:create"
  | "motion:cancel"
  | "motion:seal"
  | "motion:vote"
  /* Proposals */
  | "proposal:view"
  | "proposal:create"
  | "proposal:react"
  | "proposal:archive"
  /* Bylaws — changes are always proposed, never applied directly */
  | "bylaw:view"
  | "bylaw:propose"
  /* Residents and the units they live in */
  | "unit:create"
  | "unit:delete"
  | "resident:view"
  | "resident:assign"
  | "resident:remove"
  /* Administrative overview of a building, and its own details */
  | "admin:overview"
  | "building:edit"
  | "building:delete";

const RESIDENT: readonly Capability[] = [
  "motion:view",
  "motion:vote",
  "proposal:view",
  "proposal:create",
  "proposal:react",
  "bylaw:view",
];

const ADMIN: readonly Capability[] = [
  "motion:view",
  "motion:create",
  "motion:cancel",
  "motion:seal",
  "proposal:view",
  "proposal:archive",
  "bylaw:view",
  "bylaw:propose",
  "unit:create",
  "unit:delete",
  "resident:view",
  "resident:assign",
  "resident:remove",
  "admin:overview",
  "building:edit",
  "building:delete",
];

/**
 * Note what the administrator set does *not* contain: `motion:vote`,
 * `proposal:create` and `proposal:react`. Running a vote and taking part in it
 * are separate jobs. The same person does both — by switching panels — but
 * never in the same breath, so the record always says which hat was on.
 */
const MATRIX: Record<Role, ReadonlySet<Capability>> = {
  resident: new Set(RESIDENT),
  admin: new Set(ADMIN),
  // Reserved for an operator role that spans organisations. Nothing returns it
  // yet — see `roleOf`. It exists so that adding it later is a change to this
  // file only, rather than to every call site.
  superuser: new Set([...RESIDENT, ...ADMIN]),
};

/**
 * The role a viewer holds right now.
 *
 * Both inputs matter. The panel says which job the viewer came here to do; the
 * membership says whether this building grants it. Administrator rights are per
 * building, so an admin panel scoped to a building where the viewer is an
 * ordinary resident grants nothing extra.
 *
 * `membership` is null in the aggregate scope, where every building in the
 * panel qualifies by construction — the panel alone settles the role.
 */
export function roleOf(panel: Panel, membership: OrgMembership | null): Role {
  // When a superuser flag arrives on the account, it is checked here, ahead of
  // everything else, and returns "superuser".
  if (panel !== "admin") return "resident";
  return membership === null || membership.isAdmin ? "admin" : "resident";
}

export function can(role: Role, capability: Capability): boolean {
  return MATRIX[role].has(capability);
}

/**
 * Denial messages travel to the user as-is (`{ detail }`), so they say what to
 * do rather than what failed. The panel-specific ones matter most: an
 * administrator hitting the vote endpoint holds the right, just not in the
 * panel they are standing in, and the message has to say so.
 */
const DENIED: Record<Capability, string> = {
  "motion:view": "You cannot view motions in this building.",
  "motion:create": "Only an administrator can create a motion.",
  "motion:cancel": "Only an administrator can cancel a motion.",
  "motion:seal": "Only an administrator can seal a motion.",
  "motion:vote":
    "Ballots are cast from the resident panel. Switch panels to vote with your unit.",
  "proposal:view": "You cannot view proposals in this building.",
  "proposal:create":
    "Proposals come from residents. Switch to the resident panel to submit one.",
  "proposal:react":
    "Reactions come from residents. Switch to the resident panel to react.",
  "proposal:archive": "Only an administrator can archive a proposal.",
  "bylaw:view": "You cannot view the bylaws of this building.",
  "bylaw:propose": "Only an administrator can propose a change to the bylaws.",
  "unit:create": "Only an administrator can add a unit to a building.",
  "unit:delete": "Only an administrator can remove a unit from a building.",
  "resident:view": "Only an administrator can view the resident directory.",
  "resident:assign": "Only an administrator can assign a resident to a unit.",
  "resident:remove": "Only an administrator can remove a resident from a unit.",
  "admin:overview": "Administrator access required.",
  "building:edit": "Only an administrator of this building can change its details.",
  "building:delete": "Only an administrator of this building can ask to delete it.",
};

export function denialMessage(capability: Capability): string {
  return DENIED[capability];
}
