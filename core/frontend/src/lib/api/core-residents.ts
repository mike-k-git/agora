import "server-only";

import { z } from "zod";

import { compareRecordNumber } from "@/lib/api/ordering";
import type {
  CreatedInvite,
  OrgMembership,
  ResidentRole,
  UnitDetail,
  UnitInvite,
  UnitOccupant,
  UnitSummary,
} from "@/lib/api/types";
import { proxyJson } from "@/lib/api/upstream";
import { can, denialMessage, roleOf } from "@/lib/auth/permissions";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { t } from "@/lib/i18n";
import { ApiError } from "@/lib/mock/store";

/**
 * Assembles the resident directory of one building out of what Core actually
 * serves.
 *
 * Core has no single "residents" endpoint and no `UnitSummary` shape. It has
 * two administrative reads that together cover the screen:
 *
 * - `GET /organizations/{id}` — the building and every unit in it, including
 *   the empty ones. This is the spine: a directory that only listed occupied
 *   units would hide exactly the rows an administrator opens it to fill.
 * - `GET /organizations/{id}/memberships` — who occupies those units, as
 *   `{unitId, userEmail, type}` rows with a validity window.
 *
 * Both are refused to anyone who is not an administrator of that organization,
 * which is the access rule the directory needs; the caller still filters the
 * buildings it asks about, so a refusal here means the two sides disagree.
 *
 * Three fields of `UnitSummary` have no source in Core today. They are filled
 * in the least dishonest way available and each one is written down in
 * `docs/BACKEND-CONTRACT.md` §2.1 — see `toUnitSummary` below.
 */

const unitSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    number: z.string().nullable(),
  })
  .loose();

const organizationDetailSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    address: z.string().nullable(),
    units: z.array(unitSchema),
  })
  .loose();

const membershipSchema = z
  .object({
    id: z.string(),
    unitId: z.string().nullable(),
    userEmail: z.string().nullable(),
    type: z.enum(["OWNER", "TENANT"]).nullable(),
    validFrom: z.string().nullable(),
    validTo: z.string().nullable(),
  })
  .loose();

type CoreMembership = z.infer<typeof membershipSchema>;

/**
 * Parses an upstream body, failing with a sentence rather than letting
 * `undefined` reach a component.
 *
 * `502` and not `500`: the deployment is fine, the answer it got was not, and
 * whoever reads the log has to know which of the two services to look at.
 */
function parse<T>(schema: z.ZodType<T>, body: unknown, route: string): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(
      502,
      `The backend's ${route} response did not match the expected shape.`,
    );
  }
  return result.data;
}

/**
 * Whether a membership is in force right now.
 *
 * Core keeps ended memberships as rows with a `validTo` in the past — the
 * record of who lived where is part of the governance history and is not
 * deleted. The directory shows the present, so it reads the window rather than
 * the row's existence.
 */
function inForce(membership: CoreMembership, now: number): boolean {
  const from = membership.validFrom ? Date.parse(membership.validFrom) : null;
  const to = membership.validTo ? Date.parse(membership.validTo) : null;

  if (from !== null && !Number.isNaN(from) && from > now) return false;
  if (to !== null && !Number.isNaN(to) && to <= now) return false;
  return true;
}

/**
 * One unit, as the residents screen wants it.
 *
 * The three fields Core cannot answer yet, and why they are filled this way:
 *
 * - `ownerName` / `tenantName` carry the **email**. `users.first_name` and
 *   `last_name` are stored, but the membership serializer upstream selects
 *   only `userEmail`, so an email is the only thing here that identifies a
 *   person; it renders under the "Owner"/"Tenant" label and an administrator
 *   recognises it. Swapping it for a name is a one-line change here once the
 *   field is served.
 * - `status` is always `"active"`. Core has no notion of a decommissioned unit.
 *   Deriving it from "has no members" would be wrong — a vacant unit is one an
 *   administrator still has to fill, not one that left the building.
 * - `votingWeight` is `null`, meaning *unknown*, and the screen prints "—"
 *   rather than a share. There is no weight column anywhere in
 *   `schema.prisma`, and any placeholder — 1, 0, an equal split — would render
 *   as a governance fact that nothing stored actually says.
 */
function toUnitSummary(
  unit: z.infer<typeof unitSchema>,
  org: { id: string; name: string },
  occupants: CoreMembership[],
): UnitSummary {
  const seat = (role: "OWNER" | "TENANT") =>
    occupants.find((m) => m.type === role)?.userEmail ?? null;

  return {
    id: unit.id,
    org,
    // `number` is nullable upstream and is what the screen keys on visually.
    // `name` is the fallback an administrator would have typed instead; a unit
    // with neither predates the create endpoint, which requires a number.
    unitNumber: unit.number ?? unit.name ?? t.common.notAvailable,
    ownerName: seat("OWNER"),
    tenantName: seat("TENANT"),
    status: "active",
    votingWeight: null,
  };
}

/**
 * The buildings this request may read the directory of.
 *
 * Rights are held per building — an administrator of one is an ordinary
 * resident in every other — so the capability is resolved against each
 * membership rather than against `viewer.role`. In the all-buildings scope
 * `viewer.role` is the panel's coarse role (`roleOf` sees no membership and
 * answers "admin"), which would wave through buildings where this account
 * administers nothing.
 *
 * Nothing readable anywhere is a refusal, not an empty directory: an empty list
 * would tell a resident their building has no units in it.
 */
export function readableBuildings(viewer: ScopedViewer): OrgMembership[] {
  const managed = viewer.memberships.filter((membership) =>
    can(roleOf(viewer.panel, membership), "resident:view"),
  );

  if (managed.length === 0) {
    throw new ApiError(403, denialMessage("resident:view"));
  }

  return managed;
}

const inviteSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    unitId: z.string(),
    role: z.enum(["OWNER", "TENANT"]),
    status: z.enum(["PENDING", "CLAIMED", "REVOKED"]),
    expiresAt: z.string(),
  })
  .loose();

const createdInviteSchema = inviteSchema.extend({ claimToken: z.string() });

type CoreInvite = z.infer<typeof inviteSchema>;

function toUnitInvite(invite: CoreInvite): UnitInvite {
  return {
    inviteId: invite.id,
    email: invite.email,
    role: invite.role === "OWNER" ? "owner" : "tenant",
    expiresAt: invite.expiresAt,
  };
}

/**
 * One occupant, as the detail screen wants them.
 *
 * Core's membership row is the tenure itself, so its `id` is what ends it.
 * `userEmail` is nullable upstream — a membership whose user was erased keeps
 * the row and loses the address — and the screen shows the gap rather than
 * inventing a name for it.
 */
function toOccupant(membership: CoreMembership): UnitOccupant {
  return {
    membershipId: membership.id,
    email: membership.userEmail,
    role: membership.type === "OWNER" ? "owner" : "tenant",
    since: membership.validFrom,
  };
}

type OrganizationDetail = z.infer<typeof organizationDetailSchema>;

function orgPathOf(orgId: string): string {
  return `/organizations/${encodeURIComponent(orgId)}`;
}

async function fetchOrganization(
  orgId: string,
  auth: { accessToken?: string },
): Promise<OrganizationDetail> {
  const path = orgPathOf(orgId);
  return parse(organizationDetailSchema, await proxyJson<unknown>(path, auth), `GET ${path}`);
}

async function fetchMemberships(
  orgId: string,
  auth: { accessToken?: string },
): Promise<CoreMembership[]> {
  const path = `${orgPathOf(orgId)}/memberships`;
  return parse(z.array(membershipSchema), await proxyJson<unknown>(path, auth), `GET ${path}`);
}

/**
 * The session's name for a building wins over the upstream one: it is what the
 * switcher shows, and a badge that disagrees with the switcher reads as two
 * different buildings.
 */
function orgRefOf(membership: OrgMembership, detail: OrganizationDetail) {
  return { id: membership.orgId, name: membership.orgName || (detail.name ?? "") };
}

/** Occupants of each unit that are in force right now, keyed by unit. */
function occupantsByUnit(
  memberships: CoreMembership[],
  now = Date.now(),
): Map<string, CoreMembership[]> {
  const byUnit = new Map<string, CoreMembership[]>();
  for (const record of memberships) {
    if (record.unitId === null || !inForce(record, now)) continue;
    const bucket = byUnit.get(record.unitId);
    if (bucket) bucket.push(record);
    else byUnit.set(record.unitId, [record]);
  }
  return byUnit;
}

/**
 * The resident directory of one building, ordered by unit number.
 *
 * The two upstream reads are issued together: they are independent, and one
 * round trip each way is already the cost of not having a residents endpoint.
 * A failure in either rejects the whole building rather than rendering a
 * directory with the occupants silently missing.
 */
export async function fetchOrgUnits(
  membership: OrgMembership,
  auth: { accessToken?: string },
): Promise<UnitSummary[]> {
  const [detail, memberships] = await Promise.all([
    fetchOrganization(membership.orgId, auth),
    fetchMemberships(membership.orgId, auth),
  ]);

  const org = orgRefOf(membership, detail);
  const byUnit = occupantsByUnit(memberships);

  return detail.units
    .map((unit) => toUnitSummary(unit, org, byUnit.get(unit.id) ?? []))
    .sort((a, b) => compareRecordNumber(a.unitNumber, b.unitNumber));
}

/**
 * Adds a unit to a building.
 *
 * The one write in this file, and the only one of the directory's operations
 * Core serves directly. It answers with `{id, name, number}` — the unit and
 * nothing about who is in it, which is correct, because nobody is yet.
 *
 * An empty name is dropped rather than sent: Core's schema is
 * `trim().min(1)` on an optional field, so `""` is a 400 while an absent field
 * is what "no name" means.
 */
export async function createOrgUnit(
  membership: OrgMembership,
  input: { number: string; name?: string },
  auth: { accessToken?: string },
): Promise<UnitSummary> {
  const path = `${orgPathOf(membership.orgId)}/units`;
  const name = input.name?.trim();

  const body = await proxyJson<unknown>(path, {
    ...auth,
    method: "POST",
    body: JSON.stringify(name ? { number: input.number, name } : { number: input.number }),
  });

  return toUnitSummary(
    parse(unitSchema, body, `POST ${path}`),
    { id: membership.orgId, name: membership.orgName ?? "" },
    [],
  );
}

/**
 * Finds which of the viewer's buildings a unit is in.
 *
 * The browser sends a unit id and may not name a building
 * (`docs/BACKEND-CONTRACT.md` §3.2), and Core has no endpoint that answers
 * "which building is this unit in" — `GET /units/{id}` does not exist, only
 * PATCH and DELETE do. So the buildings the session may read are asked for
 * their unit lists at once, and the one that has it wins.
 *
 * A unit in a building the viewer cannot read is `404`, not `403`: saying
 * "you may not see this one" confirms it exists, and cross-building lookups are
 * answered as absence (§3.3).
 */
async function findUnitBuilding(
  memberships: OrgMembership[],
  unitId: string,
  auth: { accessToken?: string },
): Promise<{
  membership: OrgMembership;
  detail: OrganizationDetail;
  unit: OrganizationDetail["units"][number];
}> {
  const details = await Promise.all(
    memberships.map((membership) => fetchOrganization(membership.orgId, auth)),
  );

  for (const [index, detail] of details.entries()) {
    const unit = detail.units.find((candidate) => candidate.id === unitId);
    if (unit) return { membership: memberships[index], detail, unit };
  }

  throw new ApiError(404, "Unit not found.");
}

async function fetchInvites(
  orgId: string,
  auth: { accessToken?: string },
): Promise<CoreInvite[]> {
  const path = `${orgPathOf(orgId)}/invites`;
  return parse(z.array(inviteSchema), await proxyJson<unknown>(path, auth), `GET ${path}`);
}

/**
 * One unit, for the detail screen.
 *
 * Assembled rather than proxied, from the building that turns out to hold it:
 * its occupants come from the membership list and its outstanding invitations
 * from the invite list, both of which are per building and admin-only.
 */
export async function fetchUnitDetail(
  memberships: OrgMembership[],
  unitId: string,
  auth: { accessToken?: string },
): Promise<UnitDetail> {
  const { membership, detail, unit } = await findUnitBuilding(memberships, unitId, auth);

  const [memberRows, invites] = await Promise.all([
    fetchMemberships(membership.orgId, auth),
    fetchInvites(membership.orgId, auth),
  ]);

  const occupants = occupantsByUnit(memberRows).get(unitId) ?? [];

  return {
    ...toUnitSummary(unit, orgRefOf(membership, detail), occupants),
    occupants: occupants.map(toOccupant),
    // Any tenure of the viewer's in this unit makes it theirs. Someone holding
    // two units sees both marked, and an owner who also rents it is still its
    // occupant.
    isOwnUnit: membership.units.some((tenure) => tenure.unitId === unitId),
    // Motions do not exist upstream at all, so there is no participation
    // history to read and none is invented. The screen renders its empty state,
    // which says the unit has taken part in nothing yet — true, and the only
    // thing that can be said.
    participation: [],
    pendingInvites: invites
      .filter((invite) => invite.unitId === unitId && invite.status === "PENDING")
      .map(toUnitInvite),
  };
}

/**
 * Invites somebody to a unit.
 *
 * This is what "assign a resident" actually is against Core, and the difference
 * is not cosmetic. `POST /organizations/{id}/memberships` — the endpoint that
 * would place a person directly — takes a **`userId`**, and nothing in the API
 * turns an email into one: there is no lookup endpoint, and the membership list
 * serializes `userEmail` without the id. An administrator knows the person by
 * their address, so the invitation is the only path that exists.
 *
 * It is also the more honest one. Somebody joining a building accepts; they are
 * not placed in it by another person's click.
 *
 * The claim token comes back once and is never retrievable again, so the caller
 * has to put it in front of the administrator immediately.
 */
export async function createUnitInvite(
  memberships: OrgMembership[],
  unitId: string,
  input: { email: string; role: ResidentRole },
  auth: { accessToken?: string },
): Promise<CreatedInvite> {
  const { membership } = await findUnitBuilding(memberships, unitId, auth);
  const path = `${orgPathOf(membership.orgId)}/invites`;

  const body = await proxyJson<unknown>(path, {
    ...auth,
    method: "POST",
    body: JSON.stringify({
      email: input.email,
      unitId,
      role: input.role === "owner" ? "OWNER" : "TENANT",
    }),
  });

  const created = parse(createdInviteSchema, body, `POST ${path}`);
  return { invite: toUnitInvite(created), claimToken: created.claimToken };
}

/**
 * Ends somebody's tenure of a unit.
 *
 * Upstream this is `PATCH /memberships/{id}` with a `validTo`, and the shape is
 * the right one: the row stays and stops applying. Who lived where is part of
 * the governance record — the ballots that unit cast were cast by whoever held
 * it at the time — so a tenure is closed, never deleted.
 *
 * `validTo` is sent as now rather than omitted, because "ended" needs a moment
 * to be true from, and the caller's clock is the only one this app has.
 */
export async function endUnitMembership(
  memberships: OrgMembership[],
  unitId: string,
  membershipId: string,
  auth: { accessToken?: string },
): Promise<void> {
  await findUnitBuilding(memberships, unitId, auth);

  await proxyJson<unknown>(`/memberships/${encodeURIComponent(membershipId)}`, {
    ...auth,
    method: "PATCH",
    body: JSON.stringify({ validTo: new Date().toISOString() }),
  });
}

/**
 * Withdraws an invitation that has not been accepted.
 *
 * Upstream this is `DELETE /invites/{id}`, which needs no building — the id is
 * enough, and Core checks that the caller administers the invite's own
 * organization. The unit is still resolved first so that the same access rule
 * as everything else on this screen decides whether the request happens at all.
 */
export async function revokeUnitInvite(
  memberships: OrgMembership[],
  unitId: string,
  inviteId: string,
  auth: { accessToken?: string },
): Promise<void> {
  await findUnitBuilding(memberships, unitId, auth);

  await proxyJson<unknown>(`/invites/${encodeURIComponent(inviteId)}`, {
    ...auth,
    method: "DELETE",
  });
}
