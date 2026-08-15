import "server-only";

import { z } from "zod";

import { compareRecordNumber } from "@/lib/api/ordering";
import type { OrgMembership, UnitSummary } from "@/lib/api/types";
import { proxyJson } from "@/lib/api/upstream";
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
  const orgPath = `/organizations/${encodeURIComponent(membership.orgId)}`;

  const [detailBody, membershipsBody] = await Promise.all([
    proxyJson<unknown>(orgPath, auth),
    proxyJson<unknown>(`${orgPath}/memberships`, auth),
  ]);

  const detail = parse(organizationDetailSchema, detailBody, `GET ${orgPath}`);
  const memberships = parse(
    z.array(membershipSchema),
    membershipsBody,
    `GET ${orgPath}/memberships`,
  );

  // The session's name for the building wins over the upstream one: it is what
  // the switcher shows, and a badge that disagrees with the switcher reads as
  // two different buildings.
  const org = { id: membership.orgId, name: membership.orgName || (detail.name ?? "") };

  const now = Date.now();
  const byUnit = new Map<string, CoreMembership[]>();
  for (const record of memberships) {
    if (record.unitId === null || !inForce(record, now)) continue;
    const bucket = byUnit.get(record.unitId);
    if (bucket) bucket.push(record);
    else byUnit.set(record.unitId, [record]);
  }

  return detail.units
    .map((unit) => toUnitSummary(unit, org, byUnit.get(unit.id) ?? []))
    .sort((a, b) => compareRecordNumber(a.unitNumber, b.unitNumber));
}
