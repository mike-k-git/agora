import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAuthService } from "../../src/modules/auth/service";
import { InactiveUserError, UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createMotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { InvalidMotionDraftError } from "../../src/modules/motions/draft-input";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !decodeURIComponent(new URL(databaseUrl).pathname.slice(1)).endsWith("_test")) {
  throw new Error("Motion catalog tests require TEST_DATABASE_URL ending in _test");
}
const testDatabaseUrl = databaseUrl;
const now = new Date("2026-10-06T12:00:00.000Z");
const passwordHash = "test-only-password-hash";
interface Fixture {
  database: DatabaseClient; organizationId: string; foreignOrganizationId: string;
  adminId: string; memberId: string; futureId: string; endedId: string; strangerId: string; erasedId: string;
}
function draft(organizationId: string) {
  return {
    organizationId, title: "Install a bike rack", description: "YES approves installation; NO leaves the courtyard unchanged.",
    voteType: "OWNER_VOTING" as const, quorumThreshold: "0.5000", passingThreshold: "0.6600",
    opensAt: new Date("2026-11-01T12:00:00.000Z"), closesAt: new Date("2026-11-03T12:00:00.000Z"),
  };
}

async function routeContext(database: DatabaseClient) {
  const accessTokens = createAccessTokenService(randomBytes(32));
  const auth = createAuthService({
    repository: createAuthRepository(database.prisma, () => now), passwords: await createPasswordService(),
    accessTokens, refreshCredentials: createRefreshCredentialService(),
  });
  return {
    auth, repository: createMotionCatalogRepository(database.prisma, { now: () => now }),
    headers: async (userId: string) => ({ authorization: `Bearer ${await accessTokens.issue(userId)}` }),
  };
}

test("candidate HTTP routes create a real draft and enforce scoped reads through real Core auth", async () => {
  await withFixture(async ({ database, organizationId, adminId, memberId, strangerId }) => {
    const context = await routeContext(database);
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      const fields = draft(organizationId);
      const response = await app.inject({ method: "POST", url: "/motions", headers: await context.headers(adminId), payload: {
        ...fields, opensAt: fields.opensAt.toISOString(), closesAt: fields.closesAt.toISOString(),
      } });
      assert.equal(response.statusCode, 201);
      const metadata = response.json<{ id: string; status: string }>();
      assert.equal(metadata.status, "DRAFT");
      const stored = await database.prisma.motion.findUniqueOrThrow({ where: { id: metadata.id } });
      assert.equal(stored.createdByUserId, adminId);
      assert.equal(stored.passingThreshold?.toFixed(4), "0.6600");
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId: metadata.id } }), 0);
      assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId: metadata.id } }), 0);
      assert.equal((await app.inject({ method: "GET", url: `/motions/${metadata.id}`, headers: await context.headers(adminId) })).statusCode, 200);
      for (const userId of [memberId, strangerId]) {
        assert.equal((await app.inject({ method: "GET", url: `/motions/${metadata.id}`, headers: await context.headers(userId) })).statusCode, 404);
      }
      const list = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts`, headers: await context.headers(adminId) });
      assert.deepEqual(list.json(), [response.json()]);
      assert.deepEqual((await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts`, headers: await context.headers(memberId) })).json(), []);
    } finally { await app.close(); }
  });
});

test("repository and HTTP reject short new windows atomically and persist the exact minimum without side effects", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const context = await routeContext(database);
    const fields = draft(organizationId);
    const shortClose = new Date(fields.opensAt.getTime() + 1_799_999);
    await assert.rejects(context.repository.createDraft(adminId, { ...fields, closesAt: shortClose }), InvalidMotionDraftError);
    assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      const headers = await context.headers(adminId);
      const invalid = await app.inject({ method: "POST", url: "/motions", headers, payload: {
        ...fields, opensAt: "2026-11-01T12:00:00.0001Z", closesAt: "2026-11-01T12:30:00.0000Z",
      } });
      assert.equal(invalid.statusCode, 400);
      assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
      const exactClose = new Date(fields.opensAt.getTime() + 1_800_000);
      const response = await app.inject({ method: "POST", url: "/motions", headers, payload: {
        ...fields, opensAt: fields.opensAt.toISOString(), closesAt: exactClose.toISOString(),
      } });
      assert.equal(response.statusCode, 201);
      const id = response.json<{ id: string }>().id;
      const stored = await database.prisma.motion.findUniqueOrThrow({ where: { id } });
      assert.equal(stored.status, "DRAFT");
      assert.equal(stored.opensAt!.getTime(), fields.opensAt.getTime());
      assert.equal(stored.closesAt!.getTime(), exactClose.getTime());
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId: id } }), 0);
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId: id } }), 0);
      assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId: id } }), 0);
    } finally { await app.close(); }
  });
});

test("existing short-window drafts remain readable and unchanged through real database metadata reads", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const context = await routeContext(database);
    const created = await context.repository.createDraft(adminId, draft(organizationId));
    assert.ok(created !== null);
    // Owner fixture only: model pre-rule legacy data, not a supported new write.
    const closesAt = new Date(created.opensAt!.getTime() + 60_000);
    await database.prisma.motion.update({ where: { id: created.id }, data: { closesAt } });
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      const response = await app.inject({ method: "GET", url: `/motions/${created.id}`, headers: await context.headers(adminId) });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().closesAt, closesAt.toISOString());
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } })).closesAt!.getTime(), closesAt.getTime());
    } finally { await app.close(); }
  });
});

test("candidate HTTP reads reject future/ended membership and never open a due published fixture", async () => {
  await withFixture(async ({ database, organizationId, adminId, memberId, futureId, endedId, erasedId }) => {
    const context = await routeContext(database);
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      // Test setup only: publication is not implemented by these candidate routes.
      const created = await context.repository.createDraft(adminId, {
        ...draft(organizationId), opensAt: new Date("2026-10-01T12:00:00.000Z"), closesAt: new Date("2026-10-02T12:00:00.000Z"),
      });
      assert.ok(created !== null);
      await database.prisma.motion.update({ where: { id: created.id }, data: { status: "PUBLISHED" } });
      const readable = await app.inject({ method: "GET", url: `/motions/${created.id}`, headers: await context.headers(memberId) });
      assert.equal(readable.statusCode, 200);
      assert.equal(readable.json().status, "PUBLISHED");
      for (const userId of [futureId, endedId]) {
        assert.equal((await app.inject({ method: "GET", url: `/motions/${created.id}`, headers: await context.headers(userId) })).statusCode, 404);
      }
      assert.equal((await app.inject({ method: "GET", url: `/motions/${created.id}`, headers: await context.headers(erasedId) })).statusCode, 401);
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId: created.id } }), 0);
      assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId: created.id } }), 0);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } })).status, "PUBLISHED");
    } finally { await app.close(); }
  });
});

test("an account erased after HTTP authentication cannot create a draft with stale authority", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const context = await routeContext(database);
    const authenticated = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const originalLookup = context.auth.getCurrentUser;
    context.auth.getCurrentUser = async (userId) => {
      const user = await originalLookup(userId);
      authenticated.resolve();
      await release.promise;
      return user;
    };
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    let creating: Promise<{ statusCode: number }> | undefined;
    try {
      const fields = draft(organizationId);
      creating = app.inject({ method: "POST", url: "/motions", headers: await context.headers(adminId), payload: {
        ...fields, opensAt: fields.opensAt.toISOString(), closesAt: fields.closesAt.toISOString(),
      } });
      void creating.catch((error: unknown) => authenticated.reject(error));
      await authenticated.promise;
      assert.equal(await createAuthRepository(database.prisma, () => now).eraseAccount({ userId: adminId, passwordHash, eventId: randomUUID() }), "erased");
      release.resolve();
      const response = await creating;
      assert.equal(response.statusCode, 401);
      assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
    } finally {
      release.resolve();
      await creating?.catch(() => {});
      await app.close();
    }
  });
});
async function withFixture(callback: (fixture: Fixture) => Promise<void>): Promise<void> {
  const database = createDatabaseClient(testDatabaseUrl);
  const organizationId = randomUUID(), foreignOrganizationId = randomUUID();
  const [adminId, memberId, futureId, endedId, strangerId, erasedId] = Array.from({ length: 6 }, () => randomUUID());
  const userIds = [adminId!, memberId!, futureId!, endedId!, strangerId!, erasedId!];
  try {
    await database.prisma.organization.createMany({ data: [
      { id: organizationId, name: "Motion catalog" }, { id: foreignOrganizationId, name: "Foreign catalog" },
    ] });
    for (const id of userIds) {
      await database.prisma.user.create({ data: {
        id, email: id === erasedId ? null : `catalog-${id}@example.test`,
        passwordHash: id === erasedId ? null : passwordHash,
        anonymizedAt: id === erasedId ? now : null, createdAt: now,
      } });
    }
    await database.prisma.organizationAdmin.createMany({ data: [
      { id: randomUUID(), userId: adminId!, organizationId },
      { id: randomUUID(), userId: erasedId!, organizationId },
      { id: randomUUID(), userId: strangerId!, organizationId: foreignOrganizationId },
    ] });
    const unitId = randomUUID();
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1A" } });
    await database.prisma.membership.createMany({ data: [
      { id: randomUUID(), userId: memberId!, organizationId, unitId, type: "OWNER", validFrom: now },
      { id: randomUUID(), userId: futureId!, organizationId, unitId, type: "OWNER", validFrom: new Date(now.getTime() + 1) },
      { id: randomUUID(), userId: endedId!, organizationId, unitId, type: "OWNER", validTo: now },
    ] });
    await callback({ database, organizationId, foreignOrganizationId, adminId: adminId!, memberId: memberId!, futureId: futureId!, endedId: endedId!, strangerId: strangerId!, erasedId: erasedId! });
  } finally {
    try {
      await database.prisma.$transaction(async (tx) => {
        // Owner-only fixture cleanup: remove journal history before its parent
        // motions and restore every guard in the same isolated transaction.
        const protectedTables = [
          "account_erasure_deliveries", "account_erasure_events",
          "motion_status_transitions", "motions",
        ];
        for (const table of protectedTables) {
          await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_immutable`);
        }
        await tx.accountErasureDelivery.deleteMany({ where: { event: { subjectId: { in: userIds } } } });
        await tx.accountErasureEvent.deleteMany({ where: { subjectId: { in: userIds } } });
        await tx.motionStatusTransition.deleteMany({ where: {
          motion: { organizationId: { in: [organizationId, foreignOrganizationId] } },
        } });
        await tx.motion.deleteMany({ where: { organizationId: { in: [organizationId, foreignOrganizationId] } } });
        await tx.membership.deleteMany({ where: { organizationId } });
        await tx.organizationAdmin.deleteMany({ where: { organizationId: { in: [organizationId, foreignOrganizationId] } } });
        await tx.unit.deleteMany({ where: { organizationId } });
        await tx.organization.deleteMany({ where: { id: { in: [organizationId, foreignOrganizationId] } } });
        await tx.user.deleteMany({ where: { id: { in: userIds } } });
        for (const table of protectedTables) {
          await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_immutable`);
        }
      });
    } finally { await database.disconnect(); }
  }
}

test("draft creation persists exact actor/policy metadata without freezing or queuing OPEN", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const id = randomUUID();
    const repository = createMotionCatalogRepository(database.prisma, { now: () => now, createId: () => id });
    const created = await repository.createDraft(adminId, draft(organizationId));
    assert.ok(created !== null);
    assert.equal(created.id, id); assert.equal(created.status, "DRAFT");
    assert.equal(created.createdByUserId, adminId); assert.equal(created.organizationId, organizationId);
    assert.equal(created.passingThreshold?.toFixed(4), "0.6600");
    assert.equal(created.quorumThreshold?.toFixed(4), "0.5000");
    assert.equal(created.createdAt?.toISOString(), now.toISOString());
    assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId: id } }), 0);
    assert.equal(await database.prisma.motionCommand.count({ where: { motionId: id } }), 0);
  });
});

test("draft creation denies residents, strangers, foreign organizations and stale erased authority", async () => {
  await withFixture(async ({ database, organizationId, foreignOrganizationId, adminId, memberId, strangerId, erasedId }) => {
    const repository = createMotionCatalogRepository(database.prisma, { now: () => now });
    for (const userId of [memberId, strangerId]) assert.equal(await repository.createDraft(userId, draft(organizationId)), null);
    assert.equal(await repository.createDraft(adminId, draft(foreignOrganizationId)), null);
    assert.equal(await repository.createDraft(adminId, draft(randomUUID())), null);
    await assert.rejects(repository.createDraft(erasedId, draft(organizationId)), InactiveUserError);
    assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
  });
});

test("invalid draft inputs and failed persistence leave no extra motion or outbox", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const id = randomUUID();
    const repository = createMotionCatalogRepository(database.prisma, { now: () => now, createId: () => id });
    for (const invalid of [
      { ...draft(organizationId), passingThreshold: "0.66667" },
      { ...draft(organizationId), title: " " },
      { ...draft(organizationId), closesAt: new Date("2026-10-01T12:00:00.000Z") },
      { ...draft(organizationId), createdByUserId: randomUUID() },
    ]) await assert.rejects(repository.createDraft(adminId, invalid), InvalidMotionDraftError);
    assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
    assert.ok(await repository.createDraft(adminId, draft(organizationId)));
    await assert.rejects(repository.createDraft(adminId, draft(organizationId)));
    assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 1);
    assert.equal(await database.prisma.motionCommand.count({ where: { motionId: id } }), 0);
  });
});

test("motion reads scope current membership and hide preparation rows even through explicit status filters", async () => {
  await withFixture(async ({ database, organizationId, foreignOrganizationId, adminId, memberId, futureId, endedId, strangerId, erasedId }) => {
    const statuses = ["DRAFT", "IN_PROGRESS", "PUBLISHED", "OPEN", "CLOSED_YES"] as const;
    const ids = statuses.map(() => randomUUID());
    for (const [index, status] of statuses.entries()) await database.prisma.motion.create({ data: {
      id: ids[index]!, ...draft(organizationId), status, createdByUserId: adminId, createdAt: now,
    } });
    const foreignMotionId = randomUUID();
    await database.prisma.motion.create({ data: { id: foreignMotionId, ...draft(foreignOrganizationId), status: "PUBLISHED", createdAt: now } });
    const repository = createMotionCatalogRepository(database.prisma, { now: () => now });
    assert.equal((await repository.listVisible(adminId, organizationId))?.length, 5);
    assert.deepEqual((await repository.listVisible(memberId, organizationId))?.map((row) => row.status).sort(), ["CLOSED_YES", "OPEN", "PUBLISHED"]);
    assert.deepEqual(await repository.listVisible(memberId, organizationId, { statuses: ["DRAFT", "IN_PROGRESS"] }), []);
    assert.equal(await repository.findVisible(memberId, ids[0]!), null);
    assert.equal(await repository.findVisible(memberId, ids[1]!), null);
    assert.ok(await repository.findVisible(adminId, ids[0]!));
    for (const userId of [futureId, endedId, strangerId, erasedId]) {
      assert.equal(await repository.listVisible(userId, organizationId), null);
      assert.equal(await repository.findVisible(userId, ids[2]!), null);
    }
    assert.equal(await repository.findVisible(adminId, foreignMotionId), null);
    assert.equal(await repository.findVisible(adminId, randomUUID()), null);
    const first = await repository.listVisible(adminId, organizationId, { limit: 2 });
    assert.deepEqual(first?.map((row) => row.id), [...ids].sort().slice(0, 2));
    await assert.rejects(repository.listVisible(adminId, organizationId, { limit: 101 }));
  });
});

test("draft authorization rechecks an administrator removed while its row lock is held", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
    const blocker = await pool.connect();
    const operations: Promise<unknown>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM organization_admins WHERE user_id = $1 AND organization_id = $2 FOR UPDATE", [adminId, organizationId]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      const creating = createMotionCatalogRepository(database.prisma).createDraft(adminId, draft(organizationId));
      void creating.catch(() => {});
      operations.push(creating);
      let blocked = false;
      for (let poll = 0; poll < 100; poll += 1) {
        const rows = await database.prisma.$queryRaw<Array<{ count: number }>>`SELECT count(*)::integer AS count FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
        if (rows[0]!.count > 0) { blocked = true; break; }
        await delay(10);
      }
      assert.ok(blocked, "creation waits for authority row, not a prechecked boolean");
      await blocker.query("DELETE FROM organization_admins WHERE user_id = $1 AND organization_id = $2", [adminId, organizationId]);
      await blocker.query("COMMIT");
      assert.equal(await creating, null);
      assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
    } finally {
      await blocker.query("ROLLBACK").catch(() => {});
      await Promise.allSettled(operations);
      blocker.release(); await pool.end();
    }
  });
});

test("an erasure ahead of draft creation prevents a stale authorized insert", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
    const blocker = await pool.connect();
    const operations: Promise<unknown>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [adminId]);
      const erasing = createAuthRepository(database.prisma, () => now).eraseAccount({ userId: adminId, passwordHash, eventId: randomUUID() });
      void erasing.catch(() => {});
      operations.push(erasing);
      async function waitFor(count: number) {
        for (let poll = 0; poll < 100; poll += 1) {
          // A queued exclusive erasure is also a soft blocker for the later
          // shared creation lock. Counting only the original blocker PID misses
          // that second edge in PostgreSQL's wait graph.
          const rows = await database.prisma.$queryRaw<Array<{ count: number }>>`
            SELECT count(*)::integer AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM users%'
          `;
          if (rows[0]!.count >= count) return;
          await delay(10);
        }
        throw new Error("Expected lifecycle lock contention");
      }
      await waitFor(1);
      const creating = createMotionCatalogRepository(database.prisma).createDraft(adminId, draft(organizationId));
      const rejected = assert.rejects(creating, InactiveUserError);
      void rejected.catch(() => {});
      operations.push(creating, rejected);
      await waitFor(2);
      await blocker.query("COMMIT");
      assert.equal(await erasing, "erased");
      await rejected;
      assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
    } finally {
      await blocker.query("ROLLBACK").catch(() => {});
      await Promise.allSettled(operations);
      blocker.release(); await pool.end();
    }
  });
});

test("bounded draft lock contention rolls back and remains a lifecycle timeout", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [adminId]);
      const repository = createMotionCatalogRepository(database.prisma, { lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 500 } });
      await assert.rejects(repository.createDraft(adminId, draft(organizationId)), UserLifecycleTimeoutError);
      assert.equal(await database.prisma.motion.count({ where: { organizationId } }), 0);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); await pool.end(); }
  });
});
