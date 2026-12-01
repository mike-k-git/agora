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
import type { DecisionChainResult } from "../../src/modules/motions/decision-chain";
import { applyClosedMotions, type ClosedMotionOptions } from "../../src/modules/seed/closed-motions";
import {
  applyScenario,
  type SeedMotion,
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
    database.prisma.$executeRaw`DELETE FROM motion_decision_aggregates WHERE motion_id IN
      (SELECT id FROM motions WHERE organization_id = ANY(${organizationIds}::uuid[]))`,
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

// A rerun of `make seed` keeps a closed motion only while the database still
// says what the scenario expects. The rows are the ones a real vote leaves
// (motion + sealed decision); the chain and Core's routes are stand-ins, the
// real ones run in infra/seed/rerun-check.sh.
test("closed motions: a rerun keeps one only while its outcome, sealed decision and result hold", async () => {
  const superUser = await newUser("superuser");
  const admin = await newUser("admin");
  const requester = await newUser("requester");
  const building = `Closed House ${admin.id}`;
  const contract = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const writer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
  const closed: Extract<SeedMotion, { kind: "CLOSED" }> = {
    kind: "CLOSED", title: "Seeded closed", description: "Seeded by the test.", quorum: "0.5000", passing: "0.5000",
    ballots: [{ email: "owner@seed.test", unit: "1A", choice: "yes" }], expected: "CLOSED_YES",
  };
  const scenario: SeedScenario = {
    buildings: [{ name: building, address: "5 Seed Street", admin: admin.email, units: ["1A"], residents: [], motions: [closed] }],
    pendingRequest: { email: requester.email, name: `Pending ${requester.id}`, address: "6 Seed Street" },
  };
  await applyScenario(services(superUser.id), scenario);
  const adminRow = await database.prisma.organizationAdmin.findFirst({
    where: { userId: admin.id, organization: { name: building } },
    select: { organizationId: true },
  });
  assert.ok(adminRow?.organizationId);

  // What the real vote leaves: the closed motion and its sealed decision,
  // with addresses stored lowercase. Triggers off, as the seed's insert does;
  // the snapshot and seal command the decision points to are not needed here.
  const motionId = randomUUID();
  const opensAt = new Date(Date.now() - 60 * 60 * 1000);
  const closesAt = new Date(Date.now() - 30 * 60 * 1000);
  const sealCommandId = randomUUID();
  const roster = "a".repeat(64);
  const digest = "b".repeat(64);
  await database.prisma.$transaction([
    database.prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    database.prisma.$executeRaw`
      INSERT INTO motions (id, organization_id, title, description, status, vote_type,
        quorum_threshold, passing_threshold, opens_at, closes_at, created_by_user_id, created_at, updated_at)
      VALUES (${motionId}::uuid, ${adminRow.organizationId}::uuid, ${closed.title}, ${closed.description}, 'CLOSED_YES',
        'OWNER_VOTING', 0.5, 0.5, ${opensAt}, ${closesAt}, ${admin.id}::uuid, now(), now())`,
    database.prisma.$executeRaw`
      INSERT INTO motion_decision_aggregates (motion_id, seal_command_id, outcome, tally_yes, tally_no, quorum_met,
        sealed_root, anchored_tx, sealed_at, decision_digest, signature, preimage_version, roster_root,
        passing_threshold, quorum_basis, quorum_threshold, leaf_count, chain_id, contract_address, writer_address,
        block_tag, block_number, block_hash, block_timestamp, verified_at)
      VALUES (${motionId}::uuid, ${sealCommandId}::uuid, 'passed', '1.0000', '0.0000', true,
        ${"c".repeat(64)}, ${"d".repeat(64)}, '2026-11-30T00:00:00Z', ${digest}, ${"e".repeat(130)}, 1, ${roster},
        '0.5000', 'headcount', '0.5000', 1, 31337, ${contract.toLowerCase()}, ${writer.toLowerCase()},
        'latest', '0x1', ${`0x${"f".repeat(64)}`}, '0x1', now())`,
  ]);

  let chain: DecisionChainResult = {
    kind: "matched",
    evidence: {
      chainId: 31337, contractAddress: contract, writerAddress: writer, blockTag: "latest",
      blockNumber: "0x1", blockHash: `0x${"f".repeat(64)}`, blockTimestamp: "0x1", verifiedAt: new Date().toISOString(),
    },
  };
  const asked: unknown[] = [];
  const routes: string[] = [];
  const logs: string[] = [];
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const path = String(input).replace("http://core", "");
    routes.push(path);
    if (path === "/auth/login") return Response.json({ accessToken: "a", refreshToken: "r" });
    if (path === "/auth/logout") return new Response(null, { status: 204 });
    if (path === `/motions/${motionId}/result`) {
      return Response.json({ status: "CLOSED_YES", tallyYes: "1", tallyNo: "0", ballotUnitCount: 1 });
    }
    if (path.startsWith(`/motions/${motionId}/receipt/`)) return Response.json({});
    return new Response(null, { status: 404 });
  };
  const options: ClosedMotionOptions = {
    prisma: database.prisma,
    baseUrl: "http://core",
    rpcUrl: "http://anvil:8545",
    // Checksummed, as CORE_VOTING_PROFILE_JSON holds it
    profileJson: JSON.stringify({ chain: { chainId: 31337, contractAddress: contract, writerAddress: writer } }),
    log: (line) => logs.push(line),
    fetch: fetch as typeof globalThis.fetch,
    readDecision: async (_chain, decision) => { asked.push(decision); return chain; },
  };
  const unit = await database.prisma.unit.findFirst({
    where: { organizationId: adminRow.organizationId, number: "1A" },
    select: { id: true },
  });
  assert.ok(unit);

  // Kept: the chain is asked for the sealed decision the database holds, and
  // the result and the receipt of the unit that voted are read.
  await applyClosedMotions(scenario, options);
  assert.deepEqual(asked, [{ motionId, rosterRoot: roster, decisionDigest: digest }]);
  assert.ok(routes.includes(`/motions/${motionId}/result`), routes.join(", "));
  assert.ok(routes.includes(`/motions/${motionId}/receipt/${unit.id}`), routes.join(", "));
  assert.match(logs.join("\n"), /kept .*Seeded closed: CLOSED_YES/);

  // Anvil restarted: the decision is gone from the chain.
  chain = { kind: "operator", errorCode: "invalid_decision_chain_evidence" };
  await assert.rejects(applyClosedMotions(scenario, options), (error: Error) =>
    /Seeded closed: its decision is not on the chain/.test(error.message)
    && /make seed-reset/.test(error.message) && /make stop-dev && make dev-detach/.test(error.message));

  // Sealed on another contract than this core-backend uses
  await database.prisma.$transaction([
    database.prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    database.prisma.$executeRaw`UPDATE motion_decision_aggregates
      SET contract_address = '0x0000000000000000000000000000000000000001' WHERE motion_id = ${motionId}::uuid`,
  ]);
  await assert.rejects(applyClosedMotions(scenario, options), /was sealed on chain 31337 contract 0x0000000000000000000000000000000000000001/);

  // Another outcome than the scenario expects
  await database.prisma.$transaction([
    database.prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    database.prisma.$executeRaw`UPDATE motions SET status = 'CLOSED_NO' WHERE id = ${motionId}::uuid`,
  ]);
  await assert.rejects(applyClosedMotions(scenario, options), /Seeded closed exists as CLOSED_NO, expected CLOSED_YES/);
});
