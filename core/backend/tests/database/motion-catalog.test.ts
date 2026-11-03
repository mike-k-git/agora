import { assertAccountErased } from "../helpers/account-erasure-result";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool } from "pg";

import type { DatabaseClient } from "../../src/database/prisma";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAuthService } from "../../src/modules/auth/service";
import { InactiveUserError, UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createMotionCatalogRepository, MotionDraftConflictError } from "../../src/modules/motions/catalog-repository";
import { InvalidMotionDraftError } from "../../src/modules/motions/draft-input";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !decodeURIComponent(new URL(databaseUrl).pathname.slice(1)).endsWith("_test")) {
  throw new Error("Motion catalog tests require TEST_DATABASE_URL ending in _test");
}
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

function publicationDraft(organizationId: string) {
  // Real publication uses the database clock, unlike the fixed auth/read clock.
  // Keep these new publications in the future without changing precision fixtures.
  const opensAt = new Date(Date.now() + 3_600_000);
  return { ...draft(organizationId), opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000) };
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

test("motion NUL validation returns HTTP 400 and domain refusal without partial database changes", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const context = await routeContext(database);
    const fields = draft(organizationId);
    const existing = await context.repository.createDraft(adminId, fields); assert.ok(existing);
    const before = await database.prisma.motion.findMany({ orderBy: { id: "asc" } });
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      for (const field of ["title", "description"] as const) {
        const value = "private\u0000text";
        await assert.rejects(context.repository.createDraft(adminId, { ...fields, [field]: value }), InvalidMotionDraftError);
        await assert.rejects(context.repository.updateDraft(adminId, existing.id, { [field]: value }), InvalidMotionDraftError);
        for (const method of ["POST", "PATCH"] as const) {
          const response: { statusCode: number; body: string } = await app.inject({ method, url: method === "POST" ? "/motions" : `/motions/${existing.id}`,
            headers: await context.headers(adminId), payload: method === "POST"
              ? { ...fields, opensAt: fields.opensAt.toISOString(), closesAt: fields.closesAt.toISOString(), [field]: value }
              : { [field]: value } });
          assert.equal(response.statusCode, 400);
          assert.ok(!response.body.includes("private"));
        }
      }
      assert.deepEqual(await database.prisma.motion.findMany({ orderBy: { id: "asc" } }), before);
      assert.equal(await database.prisma.motionCommand.count(), 0);
      assert.equal(await database.prisma.motionStatusTransition.count(), 0);
    } finally { await app.close(); }
  });
});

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
      assert.deepEqual(list.json(), { items: [response.json()], nextCursor: null });
      assert.deepEqual((await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts`, headers: await context.headers(memberId) })).json(), { items: [], nextCursor: null });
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
  const motionId = randomUUID();
  await withFixture(async ({ database, organizationId, adminId, memberId, futureId, endedId, erasedId }) => {
    const context = await routeContext(database);
    const app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      // Genuine due legacy publication, seeded before upgrade; reads never
      // manufacture missing evidence or perform scheduled opening.
      const readable = await app.inject({ method: "GET", url: `/motions/${motionId}`, headers: await context.headers(memberId) });
      assert.equal(readable.statusCode, 200);
      assert.equal(readable.json().status, "PUBLISHED");
      assert.equal(readable.json().publishedAt, null);
      for (const userId of [futureId, endedId]) {
        assert.equal((await app.inject({ method: "GET", url: `/motions/${motionId}`, headers: await context.headers(userId) })).statusCode, 404);
      }
      assert.equal((await app.inject({ method: "GET", url: `/motions/${motionId}`, headers: await context.headers(erasedId) })).statusCode, 401);
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId } }), 0);
      assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId } }), 0);
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId } }), 0);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    } finally { await app.close(); }
  }, async ({ database, organizationId, adminId }) => {
    await database.prisma.motion.create({ data: {
      id: motionId, ...draft(organizationId), status: "PUBLISHED", createdByUserId: adminId,
      createdAt: now, updatedAt: now, opensAt: new Date("2026-10-01T12:00:00.000Z"), closesAt: new Date("2026-10-02T12:00:00.000Z"),
    } });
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
      assertAccountErased(await createAuthRepository(database.prisma, () => now).eraseAccount({ userId: adminId, passwordHash, eventId: randomUUID() }));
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
async function withFixture(
  callback: (fixture: Fixture) => Promise<void>,
  seedLegacy?: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const organizationId = randomUUID(), foreignOrganizationId = randomUUID();
  const [adminId, memberId, futureId, endedId, strangerId, erasedId] = Array.from({ length: 6 }, () => randomUUID());
  const userIds = [adminId!, memberId!, futureId!, endedId!, strangerId!, erasedId!];
  const context = (database: DatabaseClient): Fixture => ({ database, organizationId, foreignOrganizationId, adminId: adminId!, memberId: memberId!, futureId: futureId!, endedId: endedId!, strangerId: strangerId!, erasedId: erasedId! });
  const database = await createPublicationTestDatabase(async (database) => {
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
    await seedLegacy?.(context(database));
  });
  try { await callback(context(database)); } finally { await database.disconnect(); }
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
  const statuses = ["DRAFT", "IN_PROGRESS", "PUBLISHED", "OPEN", "CLOSED_YES"] as const;
  const ids = statuses.map(() => randomUUID()), foreignMotionId = randomUUID();
  await withFixture(async ({ database, organizationId, foreignOrganizationId, adminId, memberId, futureId, endedId, strangerId, erasedId }) => {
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
  }, async ({ database, organizationId, foreignOrganizationId, adminId }) => {
    // This read-only matrix explicitly includes genuine unsupported legacy
    // preparation states; none is inserted into an already-upgraded database.
    for (const [index, status] of statuses.entries()) await database.prisma.motion.create({ data: {
      id: ids[index]!, ...draft(organizationId), status, createdByUserId: adminId, createdAt: now,
    } });
    await database.prisma.motion.create({ data: { id: foreignMotionId, ...draft(foreignOrganizationId), status: "PUBLISHED", createdAt: now } });
  });
});

test("draft authorization rechecks an administrator removed while its row lock is held", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 });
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
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 });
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
      assertAccountErased(await erasing);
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
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 });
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

test("step 4 Core flow: create, partially edit, read, page drafts, reject short window and hide from residents", async () => {
  await withFixture(async ({ database, organizationId, adminId, memberId }) => {
    const context = await routeContext(database), app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    const headers = await context.headers(adminId);
    try {
      const fields = draft(organizationId);
      const created = await app.inject({ method: "POST", url: "/motions", headers, payload: {
        ...fields, opensAt: fields.opensAt.toISOString(), closesAt: fields.closesAt.toISOString(),
      } });
      assert.equal(created.statusCode, 201);
      const id = created.json().id, url = `/motions/${id}`;
      const original = await database.prisma.motion.findUniqueOrThrow({ where: { id } });
      const updated = await app.inject({ method: "PATCH", url, headers, payload: { title: " Two bike racks ", closesAt: "2026-11-01T12:30:00.000Z" } });
      assert.equal(updated.statusCode, 200);
      assert.equal(updated.json().title, "Two bike racks");
      assert.equal(updated.json().publishedAt, null);
      assert.equal(updated.json().description, created.json().description);
      assert.equal((await app.inject({ method: "GET", url, headers })).body, updated.body);
      const list = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts&limit=1`, headers });
      assert.deepEqual(list.json(), { items: [updated.json()], nextCursor: null });
      for (const payload of [
        { closesAt: "2026-11-01T12:29:59.999Z", title: "Must roll back" },
        { opensAt: "2026-11-01T12:00:00.0001Z" },
        { quorumThreshold: "0.50001" },
      ]) assert.equal((await app.inject({ method: "PATCH", url, headers, payload })).statusCode, 400);
      assert.equal((await app.inject({ method: "GET", url, headers })).body, updated.body);
      assert.equal((await app.inject({ method: "PATCH", url, headers: await context.headers(memberId), payload: { title: "No" } })).statusCode, 404);
      assert.equal((await app.inject({ method: "GET", url, headers: await context.headers(memberId) })).statusCode, 404);
      const stored = await database.prisma.motion.findUniqueOrThrow({ where: { id } });
      assert.equal(stored.createdByUserId, original.createdByUserId);
      assert.equal(stored.createdAt!.getTime(), original.createdAt!.getTime());
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId: id } }), 0);
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId: id } }), 0);
      assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId: id } }), 0);
    } finally { await app.close(); }
  });
});

test("partial saves validate locked merged state, preserve no-op timestamps and repair short legacy windows", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma, { now: () => new Date(now.getTime() + 1000) });
    const created = await createMotionCatalogRepository(database.prisma, { now: () => now }).createDraft(adminId, draft(organizationId));
    assert.ok(created);
    const unchanged = await repository.updateDraft(adminId, created.id, { title: ` ${created.title} `, passingThreshold: "0.6600" });
    assert.equal(unchanged!.updatedAt!.getTime(), now.getTime());
    await database.prisma.motion.update({ where: { id: created.id }, data: { closesAt: new Date(draft(organizationId).opensAt.getTime() + 60_000) } });
    await assert.rejects(repository.updateDraft(adminId, created.id, { title: "Invalid unchanged window" }), InvalidMotionDraftError);
    const repaired = await repository.updateDraft(adminId, created.id, { closesAt: new Date(draft(organizationId).opensAt.getTime() + 1_800_000) });
    assert.equal(repaired!.updatedAt!.getTime(), now.getTime() + 1000);
    assert.equal(repaired!.title, created.title);
    assert.equal(repaired!.closesAt!.getTime() - repaired!.opensAt!.getTime(), 1_800_000);
  });
});

test("ordinary edits exclude attachment/clause legacy targets, foreign targets and every non-DRAFT lifecycle", async () => {
  const legacyStatuses = ["IN_PROGRESS", "PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED", "CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN"] as const;
  const legacyIds = legacyStatuses.map(() => randomUUID());
  await withFixture(async ({ database, organizationId, foreignOrganizationId, adminId, memberId, strangerId, erasedId }) => {
    const repository = createMotionCatalogRepository(database.prisma, { now: () => now });
    const created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    for (const actor of [memberId, strangerId]) assert.equal(await repository.updateDraft(actor, created.id, { title: "No" }), null);
    await assert.rejects(repository.updateDraft(erasedId, created.id, { title: "No" }), InactiveUserError);
    assert.equal(await repository.updateDraft(adminId, randomUUID(), { title: "No" }), null);
    const foreign = await repository.createDraft(strangerId, draft(foreignOrganizationId)); assert.ok(foreign);
    assert.equal(await repository.updateDraft(adminId, foreign.id, { title: "No" }), null);
    const incomplete = await database.prisma.motion.create({ data: { id: randomUUID(), ...draft(organizationId), status: "DRAFT" } });
    await assert.rejects(repository.updateDraft(adminId, incomplete.id, { title: "Cannot invent historical timestamps" }), MotionDraftConflictError);
    await database.prisma.motion.update({ where: { id: created.id }, data: { proposedClause: "Legacy amendment" } });
    await assert.rejects(repository.updateDraft(adminId, created.id, { title: "No" }), MotionDraftConflictError);
    await database.prisma.motion.update({ where: { id: created.id }, data: { proposedClause: null } });
    const attachment = await database.prisma.attachment.create({ data: { id: randomUUID() } });
    try {
      await database.prisma.motion.update({ where: { id: created.id }, data: { attachmentId: attachment.id } });
      await assert.rejects(repository.updateDraft(adminId, created.id, { title: "No" }), MotionDraftConflictError);
    } finally {
      await database.prisma.motion.update({ where: { id: created.id }, data: { attachmentId: null } });
      await database.prisma.attachment.delete({ where: { id: attachment.id } });
    }
    for (const id of legacyIds) {
      await assert.rejects(repository.updateDraft(adminId, id, { title: "No" }), MotionDraftConflictError);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id } })).title, draft(organizationId).title);
    }
  }, async ({ database, organizationId }) => {
    for (const [index, status] of legacyStatuses.entries()) {
      await database.prisma.motion.create({ data: { id: legacyIds[index]!, ...draft(organizationId), status, createdAt: now, updatedAt: now } });
    }
  });
});

test("another current administrator may edit without replacing the original creator", async () => {
  await withFixture(async ({ database, organizationId, adminId, memberId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId, userId: memberId } });
    const edited = await repository.updateDraft(memberId, created.id, { title: "Edited by another administrator" });
    assert.equal(edited!.createdByUserId, adminId);
    assert.equal(edited!.title, "Edited by another administrator");
    assert.equal(edited!.status, "DRAFT");
  });
});

test("catalog pagination preserves exact UUID boundaries and publishedAt only for journalled publication", async () => {
  const legacyId = randomUUID();
  await withFixture(async ({ database, organizationId, adminId, memberId }) => {
    const context = await routeContext(database), app = buildMotionCatalogTestApp(context.auth, context.repository, { database });
    try {
      const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
      for (const id of ids) await database.prisma.motion.create({ data: { id, ...publicationDraft(organizationId), status: "DRAFT", createdAt: now, updatedAt: now } });
      let cursor: string | null = null; const seen: string[] = [];
      do {
        const page: { statusCode: number; json(): { items: Array<{ id: string }>; nextCursor: string | null } } =
          await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts&limit=2${cursor ? `&cursor=${cursor}` : ""}`, headers: await context.headers(adminId) });
        assert.equal(page.statusCode, 200); seen.push(...page.json().items.map((row: { id: string }) => row.id)); cursor = page.json().nextCursor;
        if (seen.length === 2) await database.prisma.motion.delete({ where: { id: ids[1]! } });
      } while (cursor);
      assert.deepEqual(seen, ids);
      assert.ok(await createMotionPublicationRepository(database.prisma).publish(adminId, ids[0]!));
      const published = await app.inject({ method: "GET", url: `/motions/${ids[0]}`, headers: await context.headers(memberId) });
      const transition = await database.prisma.motionStatusTransition.findFirstOrThrow({ where: { motionId: ids[0]! } });
      assert.equal(published.json().publishedAt, transition.changedAt.toISOString());
      assert.equal((await app.inject({ method: "GET", url: `/motions/${legacyId}`, headers: await context.headers(memberId) })).json().publishedAt, null);
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId: legacyId } }), 0);
      const firstPage = await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts&limit=1`, headers: await context.headers(adminId) });
      assert.equal(typeof firstPage.json().nextCursor, "string");
      await database.prisma.organizationAdmin.deleteMany({ where: { userId: adminId, organizationId } });
      assert.equal((await app.inject({ method: "GET", url: `/motions?organizationId=${organizationId}&scope=drafts&cursor=${firstPage.json().nextCursor}`, headers: await context.headers(adminId) })).statusCode, 404);
    } finally { await app.close(); }
  }, async ({ database, organizationId }) => {
    await database.prisma.motion.create({ data: { id: legacyId, ...draft(organizationId), status: "PUBLISHED", createdAt: now, updatedAt: now } });
  });
});

async function waitForBlock(database: DatabaseClient, pid: number, count = 1): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await database.prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::integer AS count FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
        AND (${pid} = ANY(pg_blocking_pids(pid)) OR (${count} > 1 AND query LIKE '%FROM motions%'))
    `;
    if (rows[0]!.count >= count) return;
    await delay(10);
  }
  throw new Error("Expected a real row lock wait");
}

test("queued PATCH reads committed publication state after waiting and never edits published content", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, publicationDraft(organizationId)); assert.ok(created);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 }), blocker = await pool.connect();
    const publication = createMotionPublicationRepository(database.prisma);
    let updating: Promise<unknown> | undefined, publishing: ReturnType<typeof publication.publish> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [adminId]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      publishing = publication.publish(adminId, created.id); void publishing.catch(() => {});
      await waitForBlock(database, pid); // Real publisher owns motion, waits for actor.
      updating = repository.updateDraft(adminId, created.id, { title: "Cannot win after publication" }); void updating.catch(() => {});
      await waitForBlock(database, pid, 2);
      await blocker.query("COMMIT");
      assert.equal((await publishing)?.status, "PUBLISHED");
      await assert.rejects(updating, MotionDraftConflictError);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } })).title, created.title);
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId: created.id } }), 1);
      assert.ok(await database.prisma.notification.count() > 0);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await updating?.catch(() => {}); await publishing?.catch(() => {}); blocker.release(); await pool.end(); }
  });
});

test("serialized overlapping saves are last-write-wins and disjoint saves retain both changes", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 }), blocker = await pool.connect();
    const pending: Promise<unknown>[] = [];
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [created.id]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      const first = repository.updateDraft(adminId, created.id, { title: "First", description: "Keep this description" }); pending.push(first); void first.catch(() => {});
      await waitForBlock(database, pid);
      const second = repository.updateDraft(adminId, created.id, { title: "Second" }); pending.push(second); void second.catch(() => {});
      await waitForBlock(database, pid, 2);
      await blocker.query("COMMIT"); await Promise.all(pending);
      const stored = await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } });
      assert.equal(stored.title, "Second"); assert.equal(stored.description, "Keep this description");
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); await pool.end(); }
  });
});

test("PATCH rechecks revoked admin authority and erased lifecycle after actual lock waits", async () => {
  for (const kind of ["admin", "erasure"] as const) await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 }), blocker = await pool.connect();
    let updating: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query(kind === "admin" ? "SELECT id FROM organization_admins WHERE user_id = $1 FOR UPDATE" : "SELECT id FROM users WHERE id = $1 FOR UPDATE", [adminId]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      updating = repository.updateDraft(adminId, created.id, { title: "Must not persist" }); void updating.catch(() => {});
      await waitForBlock(database, pid);
      if (kind === "admin") await blocker.query("DELETE FROM organization_admins WHERE user_id = $1", [adminId]);
      else await blocker.query("UPDATE users SET anonymized_at = clock_timestamp(), email = NULL, password_hash = NULL WHERE id = $1", [adminId]);
      await blocker.query("COMMIT");
      if (kind === "admin") assert.equal(await updating, null); else await assert.rejects(updating, InactiveUserError);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } })).title, created.title);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await updating?.catch(() => {}); blocker.release(); await pool.end(); }
  });
});

test("PATCH lock contention is bounded and leaves the entire draft unchanged", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma, { lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 500 } });
    const created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 }), blocker = await pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [created.id]);
      await assert.rejects(repository.updateDraft(adminId, created.id, { title: "Timeout" }), UserLifecycleTimeoutError);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } })).title, created.title);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); await pool.end(); }
  });
});

test("an edit that wins serialization is the version read by a queued publication", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, publicationDraft(organizationId)); assert.ok(created);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 });
    const blocker = await pool.connect();
    const publication = createMotionPublicationRepository(database.prisma);
    let updating: Promise<unknown> | undefined, publishing: ReturnType<typeof publication.publish> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [adminId]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      updating = repository.updateDraft(adminId, created.id, { title: "The version to publish" }); void updating.catch(() => {});
      await waitForBlock(database, pid); // PATCH owns motion, waits for actor.
      publishing = publication.publish(adminId, created.id); void publishing.catch(() => {});
      await waitForBlock(database, pid, 2);
      await blocker.query("COMMIT"); await updating;
      const published = await publishing;
      assert.equal(published?.title, "The version to publish");
      assert.equal(published?.status, "PUBLISHED");
      await assert.rejects(repository.updateDraft(adminId, created.id, { title: "Too late" }), MotionDraftConflictError);
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId: created.id } }), 1);
      assert.ok(await database.prisma.notification.count() > 0);
    } finally {
      await blocker.query("ROLLBACK").catch(() => {}); await updating?.catch(() => {}); await publishing?.catch(() => {});
      blocker.release(); await pool.end();
    }
  });
});

test("actual D11 erasure and PATCH serialize in both lifecycle-lock orders", async () => {
  for (const order of ["edit-first", "erase-first"] as const) await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 1 }), blocker = await pool.connect();
    const pending: Promise<unknown>[] = [];
    try {
      await blocker.query("BEGIN");
      await blocker.query(order === "edit-first" ? "SELECT id FROM organization_admins WHERE user_id = $1 FOR UPDATE" : "SELECT id FROM users WHERE id = $1 FOR UPDATE", [adminId]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      const edit = () => repository.updateDraft(adminId, created.id, { title: "Edit won before erasure" });
      const erase = () => createAuthRepository(database.prisma, () => now).eraseAccount({ userId: adminId, passwordHash, eventId: randomUUID() });
      const first = order === "edit-first" ? edit() : erase(); pending.push(first); void first.catch(() => {});
      await waitForBlock(database, pid);
      const second = order === "edit-first" ? erase() : edit(); pending.push(second); void second.catch(() => {});
      for (let attempt = 0; attempt < 100; attempt++) {
        const rows = await database.prisma.$queryRaw<Array<{ count: number }>>`
          SELECT count(*)::integer AS count FROM pg_stat_activity WHERE datname = current_database()
            AND wait_event_type = 'Lock' AND query LIKE '%FROM users%'
        `;
        if (rows[0]!.count >= (order === "edit-first" ? 1 : 2)) break;
        if (attempt === 99) throw new Error("Expected lifecycle serialization");
        await delay(10);
      }
      await blocker.query("COMMIT");
      if (order === "edit-first") {
        assert.ok(await first); assertAccountErased(await second);
      } else {
        assertAccountErased(await first); await assert.rejects(second, InactiveUserError);
      }
      const stored = await database.prisma.motion.findUniqueOrThrow({ where: { id: created.id } });
      assert.equal(stored.title, order === "edit-first" ? "Edit won before erasure" : created.title);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); await pool.end(); }
  });
});

test("untouched stored sub-millisecond tails participate in PATCH minimum validation", async () => {
  await withFixture(async ({ database, organizationId, adminId }) => {
    const repository = createMotionCatalogRepository(database.prisma), created = await repository.createDraft(adminId, draft(organizationId)); assert.ok(created);
    await database.prisma.$executeRaw`
      UPDATE motions SET opens_at = '2026-11-01T12:00:00.000900Z'::timestamptz,
        closes_at = '2026-11-01T12:30:00.000800Z'::timestamptz WHERE id = ${created.id}::uuid
    `;
    await assert.rejects(repository.updateDraft(adminId, created.id, { title: "Do not truncate to acceptance" }), InvalidMotionDraftError);
    await assert.rejects(repository.updateDraft(adminId, created.id, { closesAt: "2026-11-01T12:30:00.000950Z" }), InvalidMotionDraftError);
    assert.ok(await repository.updateDraft(adminId, created.id, { closesAt: "2026-11-01T12:30:00.001Z" }));
    const rows = await database.prisma.$queryRaw<Array<{ exact: boolean }>>`
      SELECT opens_at = '2026-11-01T12:00:00.000900Z'::timestamptz AS exact FROM motions WHERE id = ${created.id}::uuid
    `;
    assert.equal(rows[0]!.exact, true, "an untouched timestamp must not lose precision during saving");
    await database.prisma.$executeRaw`
      UPDATE motions SET closes_at = '2026-11-01T12:30:00.000800Z'::timestamptz WHERE id = ${created.id}::uuid
    `;
    assert.ok(await repository.updateDraft(adminId, created.id, { opensAt: "2026-11-01T12:00:00.000Z" }));
    const repaired = await database.prisma.$queryRaw<Array<{ valid: boolean }>>`
      SELECT closes_at - opens_at >= interval '30 minutes' AS valid FROM motions WHERE id = ${created.id}::uuid
    `;
    assert.equal(repaired[0]!.valid, true, "a millisecond-equal replacement with a different stored tail must not be skipped as a no-op");
  });
});
