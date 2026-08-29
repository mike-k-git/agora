import "server-only";

import { z } from "zod";

import { compareRecordNumber } from "@/lib/api/ordering";
import type { OrgMembership, UnitDetail, UnitSummary } from "@/lib/api/types";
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
 * One unit, for the detail screen.
 *
 * `GET /units/{unitId}` does not exist upstream — `PATCH` and `DELETE` on that
 * path do, the read does not — so the unit is found the same way the directory
 * is assembled, from the building it belongs to.
 *
 * **Which building that is, is not in the request.** The browser passes a unit
 * id and nothing else (`docs/BACKEND-CONTRACT.md` §3.2), so the search runs over
 * the buildings the session may read: their unit lists are fetched together,
 * and only the building that actually contains the unit is asked for its
 * occupants. That is one round trip per readable building plus one, rather than
 * two per building, and it is why the two reads are not issued together here.
 *
 * A unit in a building the viewer cannot read is a `404`, not a `403`: saying
 * "you may not see this one" confirms it exists, and cross-building lookups are
 * answered as absence (§3.3).
 */
export async function fetchUnitDetail(
  memberships: OrgMembership[],
  unitId: string,
  auth: { accessToken?: string },
): Promise<UnitDetail> {
  const details = await Promise.all(
    memberships.map((membership) => fetchOrganization(membership.orgId, auth)),
  );

  const index = details.findIndex((detail) =>
    detail.units.some((unit) => unit.id === unitId),
  );
  if (index === -1) {
    throw new ApiError(404, "Unit not found.");
  }

  const membership = memberships[index];
  const detail = details[index];
  const unit = detail.units.find((candidate) => candidate.id === unitId);
  if (!unit) {
    throw new ApiError(404, "Unit not found.");
  }

  const occupants = occupantsByUnit(await fetchMemberships(membership.orgId, auth));

  return {
    ...toUnitSummary(unit, orgRefOf(membership, detail), occupants.get(unitId) ?? []),
    // Any tenure of the viewer's in this unit makes it theirs. Someone holding
    // two units sees both marked, and an owner who also rents it is still its
    // occupant.
    isOwnUnit: membership.units.some((tenure) => tenure.unitId === unitId),
    // Motions do not exist upstream at all, so there is no participation
    // history to read and none is invented. The screen renders its empty state,
    // which says the unit has taken part in nothing yet — true, and the only
    // thing that can be said.
    participation: [],
  };
}
