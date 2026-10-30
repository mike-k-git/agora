import type { PrismaClient } from "../../generated/prisma/client";
import type { AuthService } from "../auth/service";
import { canonicalizeEmail } from "../auth/service";
import type { MembershipsService } from "../memberships/service";
import type { OrganizationRequestsService } from "../organization-requests/service";
import type { OrganizationsService } from "../organizations/service";

// The demo data of `make seed` and `make seed-evaluation` (#198): buildings,
// units and one account per role, so the app is not empty on first sign-in.
// Every write goes through Core's services, so it follows the same rules as
// the API. Motions come later, once Core has routes for them.

// One password for every seed account: easy to type during a demo. It must
// pass the sign-in rule (8 to 128 characters).
export const SEED_PASSWORD = "12345678";

export type SeedRole = "OWNER" | "TENANT";

export interface SeedBuilding {
  name: string;
  address: string;
  admin: string;
  units: string[];
  residents: { email: string; unit: string; role: SeedRole }[];
}

export interface SeedScenario {
  buildings: SeedBuilding[];
  // A request the superuser has not reviewed yet, from an account with no
  // building, so the review page has something to show.
  pendingRequest: { email: string; name: string; address: string };
}

export const SCENARIO: SeedScenario = {
  buildings: [
    {
      name: "Sonnenhof 12",
      address: "Sonnenhof 12, 10115 Berlin",
      admin: "admin.sonnenhof@agora.test",
      units: ["1A", "1B", "2A", "2B", "3A", "3B"],
      residents: [
        { email: "owner1.sonnenhof@agora.test", unit: "1A", role: "OWNER" },
        { email: "owner2.sonnenhof@agora.test", unit: "2A", role: "OWNER" },
        { email: "tenant.sonnenhof@agora.test", unit: "1A", role: "TENANT" },
      ],
    },
    {
      name: "Harbour Lane 7",
      address: "7 Harbour Lane, 20457 Hamburg",
      admin: "admin.harbour@agora.test",
      units: ["1A", "1B"],
      residents: [{ email: "owner.harbour@agora.test", unit: "1A", role: "OWNER" }],
    },
  ],
  pendingRequest: {
    email: "nobuilding@agora.test",
    name: "Lindenhof 3",
    address: "Lindenhof 3, 80331 Munich",
  },
};

export interface SeedServices {
  prisma: PrismaClient;
  auth: AuthService;
  organizations: OrganizationsService;
  organizationRequests: OrganizationRequestsService;
  memberships: MembershipsService;
  superUserIds: string[];
  log: (line: string) => void;
}

// Every email the scenario signs in with, the superuser's excepted.
export function scenarioEmails(scenario: SeedScenario): string[] {
  return [
    ...scenario.buildings.flatMap((building) => [
      building.admin,
      ...building.residents.map((resident) => resident.email),
    ]),
    scenario.pendingRequest.email,
  ];
}

// Creates what is missing and leaves what exists, so a second run changes
// nothing.
export async function applyScenario(
  services: SeedServices,
  scenario: SeedScenario = SCENARIO,
): Promise<void> {
  const superUserId = await findSuperUser(services);
  const accounts = new Map<string, string>();
  for (const email of new Set(scenarioEmails(scenario))) {
    accounts.set(email, await ensureAccount(services, email));
  }
  const accountId = (email: string): string => {
    const id = accounts.get(email);
    if (id === undefined) {
      throw new Error(`no account was created for ${email}`);
    }
    return id;
  };

  for (const building of scenario.buildings) {
    const adminId = accountId(building.admin);
    const organizationId = await ensureBuilding(services, building, adminId, superUserId);
    const units = new Map<string, string>();
    for (const number of building.units) {
      units.set(number, await ensureUnit(services, organizationId, adminId, number));
    }
    for (const resident of building.residents) {
      const unitId = units.get(resident.unit);
      if (unitId === undefined) {
        throw new Error(`${building.name} has no unit ${resident.unit} for ${resident.email}`);
      }
      await ensureMembership(services, {
        organizationId,
        adminId,
        userId: accountId(resident.email),
        unitId,
        role: resident.role,
        label: `${resident.email} as ${resident.role} of ${building.name} ${resident.unit}`,
      });
    }
  }

  await ensurePendingRequest(services, scenario.pendingRequest, accountId(scenario.pendingRequest.email));
}

// The seed approves buildings as the superuser, by id, the way Core grants the
// right (SUPERUSER_USER_IDS). It must exist: dev creates it at start, prod with
// `make superuser-create`.
async function findSuperUser({ prisma, superUserIds }: SeedServices): Promise<string> {
  if (superUserIds.length > 0) {
    const user = await prisma.user.findFirst({
      where: { id: { in: superUserIds }, anonymizedAt: null },
      select: { id: true },
    });
    if (user !== null) {
      return user.id;
    }
  }
  throw new Error(
    "no superuser account exists. In prod run 'make superuser-create' first; in dev restart with 'make dev-detach'.",
  );
}

async function ensureAccount({ prisma, auth, log }: SeedServices, email: string): Promise<string> {
  const existing = await prisma.user.findUnique({
    where: { email: canonicalizeEmail(email) },
    select: { id: true, anonymizedAt: true },
  });
  if (existing !== null) {
    if (existing.anonymizedAt !== null) {
      throw new Error(`the account ${email} was erased and cannot sign in; reset the seed`);
    }
    return existing.id;
  }
  const user = await auth.register(email, SEED_PASSWORD);
  log(`created account ${email}`);
  return user.id;
}

async function ensureBuilding(
  { prisma, organizationRequests, log }: SeedServices,
  building: SeedBuilding,
  adminId: string,
  superUserId: string,
): Promise<string> {
  const existing = await prisma.organizationAdmin.findFirst({
    where: { userId: adminId, organization: { name: building.name } },
    select: { organizationId: true },
  });
  if (existing?.organizationId) {
    return existing.organizationId;
  }
  // A run stopped between the request and its approval leaves the request
  // pending, and Core takes one pending request per account: approve that one.
  const pending = await prisma.organizationRequest.findFirst({
    where: { requesterUserId: adminId, organizationName: building.name, status: "PENDING" },
    select: { id: true },
  });
  const request =
    pending ??
    (await organizationRequests.createRequest(adminId, {
      name: building.name,
      address: building.address,
    }));
  await organizationRequests.reviewRequest(superUserId, request.id, { status: "APPROVED" });
  const created = await prisma.organizationAdmin.findFirst({
    where: { userId: adminId, organization: { name: building.name } },
    select: { organizationId: true },
  });
  if (!created?.organizationId) {
    throw new Error(`approving the request for ${building.name} did not make ${building.admin} its admin`);
  }
  log(`created building ${building.name} with admin ${building.admin}`);
  return created.organizationId;
}

async function ensureUnit(
  { prisma, organizations, log }: SeedServices,
  organizationId: string,
  adminId: string,
  number: string,
): Promise<string> {
  const existing = await prisma.unit.findFirst({
    where: { organizationId, number },
    select: { id: true },
  });
  if (existing !== null) {
    return existing.id;
  }
  const unit = await organizations.createUnit(adminId, organizationId, { number });
  log(`created unit ${number}`);
  return unit.id;
}

async function ensureMembership(
  { prisma, memberships, log }: SeedServices,
  input: {
    organizationId: string;
    adminId: string;
    userId: string;
    unitId: string;
    role: SeedRole;
    label: string;
  },
): Promise<void> {
  const existing = await prisma.membership.findFirst({
    where: { userId: input.userId, unitId: input.unitId, type: input.role, validTo: null },
    select: { id: true },
  });
  if (existing !== null) {
    return;
  }
  await memberships.assignMembership(input.adminId, input.organizationId, {
    userId: input.userId,
    unitId: input.unitId,
    role: input.role,
  });
  log(`assigned ${input.label}`);
}

async function ensurePendingRequest(
  { prisma, organizationRequests, log }: SeedServices,
  request: SeedScenario["pendingRequest"],
  requesterId: string,
): Promise<void> {
  const existing = await prisma.organizationRequest.findFirst({
    where: { requesterUserId: requesterId, organizationName: request.name },
    select: { id: true },
  });
  if (existing !== null) {
    return;
  }
  await organizationRequests.createRequest(requesterId, {
    name: request.name,
    address: request.address,
  });
  log(`created the pending request ${request.name} from ${request.email}`);
}
