import "server-only";

import { z } from "zod";

import { compareRecordNumber } from "@/lib/api/ordering";
import type {
  CreatedInvite,
  EstateSummary,
  OrgMembership,
  ResidentAdded,
  ResidentRole,
  UnitDetail,
  UnitInvite,
  UnitOccupant,
  UnitSummary,
} from "@/lib/api/types";
import { proxyJson } from "@/lib/api/upstream";
import { can, denialMessage, roleOf } from "@/lib/auth/permissions";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { fill, t } from "@/lib/i18n";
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
    // Optional rather than required: a Core that has not yet been updated to
    // serve it must keep working, and the one path that needs it falls back to
    // an invitation when it is absent.
    userId: z.string().nullish(),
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
 * Renames a building, or corrects where it is.
 *
 * The only write this app makes against the organization itself. Core's body is
 * `{name?, address?}` and rejects an empty one, so the caller's schema requires
 * at least one — and `address: null` is passed through rather than dropped,
 * because clearing a wrong address is a real edit and omitting the key would
 * silently keep it.
 *
 * Answers the summary rather than the organization, so the screen that made the
 * change re-reads in one round trip instead of two.
 */
export async function updateOrganization(
  membership: OrgMembership,
  input: { name?: string; address?: string | null },
  auth: { accessToken?: string },
): Promise<EstateSummary> {
  const path = orgPathOf(membership.orgId);

  await proxyJson<unknown>(path, {
    ...auth,
    method: "PATCH",
    body: JSON.stringify({
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.address === undefined ? {} : { address: input.address }),
    }),
  });

  const [summary] = await fetchEstateSummary([membership], auth);
  return summary;
}

/**
 * What each administered building looks like, counted.
 *
 * Three reads per building, and they are the same three the directory already
 * makes — this is that data summed rather than listed, which is why it lives
 * here beside them rather than in a module of its own.
 *
 * Occupancy is counted on memberships in force, not on rows: a unit whose only
 * tenure ended last week is vacant, and counting it as occupied would hide
 * exactly the unit an administrator opened the page to find. Residents are
 * counted by person, so somebody holding three units is one resident.
 */
export async function fetchEstateSummary(
  memberships: OrgMembership[],
  auth: { accessToken?: string },
): Promise<EstateSummary[]> {
  return Promise.all(
    memberships.map(async (membership) => {
      const [detail, rows, invites] = await Promise.all([
        fetchOrganization(membership.orgId, auth),
        fetchMemberships(membership.orgId, auth),
        fetchInvites(membership.orgId, auth),
      ]);

      const now = Date.now();
      const active = rows.filter((row) => inForce(row, now));
      const occupied = new Set(active.map((row) => row.unitId).filter(Boolean));

      // Identify a person by their account where Core serves it and by their
      // address otherwise, so the same human is not counted twice for holding
      // two units.
      const who = (row: (typeof active)[number]) => row.userId ?? row.userEmail;
      const peopleOf = (type: "OWNER" | "TENANT") =>
        new Set(active.filter((row) => row.type === type).map(who).filter(Boolean)).size;

      return {
        // Core's answer wins over the session's copy, which is the opposite of
        // the directory's rule and right here: this card is a live reading of
        // the building, and it is where the name is edited. Preferring the
        // cookie would show an administrator their old name back the moment
        // they changed it.
        org: { id: membership.orgId, name: detail.name ?? membership.orgName ?? "" },
        // No fallback: a null address is a building that has none, not one
        // whose address is unknown, so falling back to the session's copy would
        // put a cleared address straight back on the screen.
        address: detail.address,
        units: detail.units.length,
        occupiedUnits: occupied.size,
        vacantUnits: Math.max(0, detail.units.length - occupied.size),
        residents: new Set(active.map(who).filter(Boolean)).size,
        owners: peopleOf("OWNER"),
        tenants: peopleOf("TENANT"),
        pendingInvites: invites.filter((invite) => invite.status === "PENDING").length,
      };
    }),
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
 * Adds somebody to a unit, by whichever of the two routes Core allows.
 *
 * `POST /organizations/{id}/memberships` places a person directly, and takes a
 * **`userId`**. There is still no endpoint that turns an arbitrary email into
 * one — no user lookup exists — but the building's own membership list now
 * serves `userId` beside `userEmail`, so anybody who has *ever* held a unit
 * here can be identified from it and seated at once.
 *
 * For an address the building has never seen there is nothing to look up, and
 * an invitation is both the only path and the honest one: a stranger joining a
 * building accepts rather than being placed by another person's click.
 *
 * Ended tenures count. Somebody who moved out is still a known account, so
 * moving them back in is an assignment and not a fresh invitation — which is
 * why the search below does not filter on `inForce`.
 */
export async function addUnitResident(
  memberships: OrgMembership[],
  unitId: string,
  input: { email: string; role: ResidentRole },
  auth: { accessToken?: string },
): Promise<ResidentAdded> {
  const { membership, detail } = await findUnitBuilding(memberships, unitId, auth);
  const email = input.email.trim().toLowerCase();

  const known = (await fetchMemberships(membership.orgId, auth)).find(
    (row) => row.userEmail?.toLowerCase() === email && row.userId,
  );

  if (!known?.userId) {
    const invited = await createUnitInvite(membership, detail, unitId, input, auth);
    return {
      outcome: "invited",
      invite: invited.invite,
      claimToken: invited.claimToken,
    };
  }

  const path = `${orgPathOf(membership.orgId)}/memberships`;
  const body = await proxyJson<unknown>(path, {
    ...auth,
    method: "POST",
    body: JSON.stringify({
      userId: known.userId,
      unitId,
      role: input.role === "owner" ? "OWNER" : "TENANT",
    }),
  });

  return {
    outcome: "assigned",
    occupant: toOccupant(parse(membershipSchema, body, `POST ${path}`)),
  };
}

/**
 * Invites somebody the building has never seen.
 *
 * Takes the building it has already been found in rather than searching for it
 * again: the caller has just done that work, and repeating it would double the
 * upstream reads on the slower of the two paths.
 *
 * The claim token comes back once and is never retrievable again, so the caller
 * has to put it in front of the administrator immediately.
 */
async function createUnitInvite(
  membership: OrgMembership,
  detail: OrganizationDetail,
  unitId: string,
  input: { email: string; role: ResidentRole },
  auth: { accessToken?: string },
): Promise<CreatedInvite> {
  const path = `${orgPathOf(membership.orgId)}/invites`;

  let body: unknown;
  try {
    body = await proxyJson<unknown>(path, {
      ...auth,
      method: "POST",
      body: JSON.stringify({
        email: input.email,
        unitId,
        role: input.role === "owner" ? "OWNER" : "TENANT",
      }),
    });
  } catch (error) {
    throw await explainInviteConflict(error, membership.orgId, detail, input.email, auth);
  }

  const created = parse(createdInviteSchema, body, `POST ${path}`);
  return { invite: toUnitInvite(created), claimToken: created.claimToken };
}

/**
 * Names the invitation that blocked this one.
 *
 * An address may hold at most one pending invite per building — upstream that
 * is `invites_organization_id_email_pending_key` — so inviting somebody to a
 * second unit while their first invitation is still outstanding is refused.
 * Core answers `409` naming neither unit, which on the detail screen reads as
 * the unit in front of the administrator being at fault when the conflict is
 * usually on another one entirely.
 *
 * The blocking invitation is in the building's own invite list, and it is only
 * looked up once the refusal has happened, so the ordinary path stays one
 * request. Saying which unit it is turns a dead end into a choice: withdraw it
 * there, or wait for it to be accepted.
 *
 * Anything else — and any failure to look the conflict up — is returned
 * unchanged. A guess dressed as an explanation would be worse than the original.
 */
async function explainInviteConflict(
  error: unknown,
  orgId: string,
  detail: OrganizationDetail,
  email: string,
  auth: { accessToken?: string },
): Promise<unknown> {
  if (!(error instanceof ApiError) || error.status !== 409) return error;

  let blocking;
  try {
    const invites = await fetchInvites(orgId, auth);
    blocking = invites.find(
      (invite) =>
        invite.status === "PENDING" &&
        invite.email.toLowerCase() === email.toLowerCase(),
    );
  } catch {
    return error;
  }

  if (!blocking) return error;

  const unit = detail.units.find((candidate) => candidate.id === blocking.unitId);

  return new ApiError(
    409,
    fill(t.residents.invitePendingElsewhere, {
      email,
      unit: unit?.number ?? unit?.name ?? t.common.notAvailable,
    }),
  );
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
