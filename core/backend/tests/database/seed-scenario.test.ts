import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import type { AuthService } from "../../src/modules/auth/service";
import { createMembershipsRepository } from "../../src/modules/memberships/repository";
import { createMembershipsService } from "../../src/modules/memberships/service";
import { createOrganizationRequestsRepository } from "../../src/modules/organization-requests/repository";
import { createOrganizationRequestsService } from "../../src/modules/organization-requests/service";
import { createOrganizationsRepository } from "../../src/modules/organizations/repository";
import { createOrganizationsService } from "../../src/modules/organizations/service";
import { createMotionServices } from "../../src/modules/motions/setup";
import {
  applyScenario,
  type SeedScenario,
  type SeedServices,
} from "../../src/modules/seed/scenario";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

let database: DatabaseClient;
const userIds: string[] = [];

before(() => {
  database = createDatabaseClient(databaseUrl);
});

after(async () => {
  const organizations = await database.prisma.organizationAdmin.findMany({
    where: { userId: { in: userIds } },
    select: { organizationId: true },
  });
  const organizationIds = organizations.flatMap((row) =>
    row.organizationId === null ? [] : [row.organizationId],
  );
  // Published motions keep a status journal that refuses deletes: the
  // triggers are off for this cleanup only.
  await database.prisma.$transaction([
    database.prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    database.prisma.$executeRaw`DELETE FROM motion_status_transitions WHERE motion_id IN
      (SELECT id FROM motions WHERE organization_id = ANY(${organizationIds}::uuid[]))`,
    database.prisma.$executeRaw`DELETE FROM motions WHERE organization_id = ANY(${organizationIds}::uuid[])`,
  ]);
  await database.prisma.unit.deleteMany({ where: { organizationId: { in: organizationIds } } });
  await database.prisma.organizationAdmin.deleteMany({ where: { userId: { in: userIds } } });
  await database.prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
  await database.prisma.organizationRequest.deleteMany({
    where: { requesterUserId: { in: userIds } },
  });
  await database.prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await database.prisma.superUser.deleteMany({ where: { id: { in: userIds } } });
  await database.disconnect();
});

// The accounts exist before the run, so the seed never registers one and the
// test needs no password or token services.
async function newUser(label: string): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  userIds.push(id);
  const email = `${label}-${id}@seed.test`;
  await database.prisma.user.create({ data: { id, email } });
  return { id, email };
}

function services(superUserId: string): SeedServices {
  const organizationsRepository = createOrganizationsRepository(database.prisma);
  return {
    prisma: database.prisma,
    auth: {
      register: () => {
        throw new Error("the test accounts exist; the seed must not register one");
      },
    } as unknown as AuthService,
    organizations: createOrganizationsService({ repository: organizationsRepository }),
    organizationRequests: createOrganizationRequestsService({
      repository: createOrganizationRequestsRepository(database.prisma),
      superUserIds: new Set([superUserId]),
    }),
    memberships: createMembershipsService({
      repository: createMembershipsRepository(database.prisma),
      organizations: organizationsRepository,
    }),
    ...createMotionServices(database.prisma, { lockTimeoutMs: 1000, statementTimeoutMs: 3000 }),
    superUserIds: [superUserId],
    log: () => {},
  };
}

test("a rerun approves the request a stopped run left pending", async () => {
  const superUser = await newUser("superuser");
  const admin = await newUser("admin");
  const requester = await newUser("requester");
  const building = `Seed House ${admin.id}`;
  const scenario: SeedScenario = {
    buildings: [
      { name: building, address: "1 Seed Street", admin: admin.email, units: ["1A"], residents: [], motions: [] },
    ],
    pendingRequest: { email: requester.email, name: `Pending ${requester.id}`, address: "2 Seed Street" },
  };
  const seed = services(superUser.id);

  // What a run stopped before the approval leaves behind
  await seed.organizationRequests.createRequest(admin.id, { name: building, address: "1 Seed Street" });

  await applyScenario(seed, scenario);

  const requests = await database.prisma.organizationRequest.findMany({
    where: { requesterUserId: admin.id, organizationName: building },
    select: { status: true },
  });
  assert.deepEqual(requests, [{ status: "APPROVED" }]);
  const adminRow = await database.prisma.organizationAdmin.findFirst({
    where: { userId: admin.id, organization: { name: building } },
    select: { organizationId: true },
  });
  assert.ok(adminRow !== null);
  assert.equal(
    await database.prisma.unit.count({ where: { organizationId: adminRow.organizationId, number: "1A" } }),
    1,
  );
});

test("motions: a draft, an upcoming one published a week ahead, none closed, and a rerun adds nothing", async () => {
  const superUser = await newUser("superuser");
  const admin = await newUser("admin");
  const requester = await newUser("requester");
  const building = `Motion House ${admin.id}`;
  const motion = { description: "Seeded by the test.", quorum: "0.5000", passing: "0.5000" } as const;
  const scenario: SeedScenario = {
    buildings: [
      {
        name: building,
        address: "3 Seed Street",
        admin: admin.email,
        units: ["1A"],
        residents: [],
        motions: [
          { kind: "DRAFT", title: "Seeded draft", ...motion },
          { kind: "UPCOMING", title: "Seeded upcoming", ...motion },
          { kind: "UPCOMING", title: "Stopped before publishing", ...motion },
          { kind: "CLOSED", title: "Seeded closed", ...motion, ballots: [], expected: "CLOSED_YES" },
        ],
      },
    ],
    pendingRequest: { email: requester.email, name: `Pending ${requester.id}`, address: "4 Seed Street" },
  };
  const seed = services(superUser.id);
  await applyScenario(seed, { ...scenario, buildings: [{ ...scenario.buildings[0]!, motions: [] }] });
  const adminRow = await database.prisma.organizationAdmin.findFirst({
    where: { userId: admin.id, organization: { name: building } },
    select: { organizationId: true },
  });
  assert.ok(adminRow?.organizationId);
  const organizationId = adminRow.organizationId;
  // What a run stopped between creating and publishing leaves behind
  const week = 7 * 24 * 60 * 60 * 1000;
  await seed.motionCatalog.createDraft(admin.id, {
    organizationId, title: "Stopped before publishing", description: motion.description, voteType: "OWNER_VOTING",
    quorumThreshold: motion.quorum, passingThreshold: motion.passing,
    opensAt: new Date(Date.now() + week), closesAt: new Date(Date.now() + 2 * week),
  });

  const read = () => database.prisma.motion.findMany({
    where: { organizationId }, select: { id: true, title: true, status: true, opensAt: true }, orderBy: { title: "asc" },
  });
  const started = Date.now();
  await applyScenario(seed, scenario);
  const first = await read();
  assert.deepEqual(first.map(({ title, status }) => ({ title, status })), [
    { title: "Seeded draft", status: "DRAFT" },
    { title: "Seeded upcoming", status: "PUBLISHED" },
    { title: "Stopped before publishing", status: "PUBLISHED" },
  ]);
  const upcoming = first.find((row) => row.title === "Seeded upcoming");
  assert.ok(upcoming?.opensAt && upcoming.opensAt.getTime() >= started + week - 60_000);

  await applyScenario(seed, scenario);
  assert.deepEqual(await read(), first);
});
