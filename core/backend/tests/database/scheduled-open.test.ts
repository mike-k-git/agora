import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool, type PoolClient } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createScheduledOpenService } from "../../src/modules/motions/scheduled-open";

const url = process.env.TEST_DATABASE_URL;
if (!url || !decodeURIComponent(new URL(url).pathname.slice(1)).endsWith("_test")) {
  throw new Error("Scheduled OPEN tests require TEST_DATABASE_URL ending in _test");
}
const testUrl = url;
interface Fixture { database: DatabaseClient; pool: Pool; organizationId: string; userId: string }
const logger = { info() {}, error() {} };

async function fixture(callback: (input: Fixture) => Promise<void>) {
  const adminUrl = new URL(testUrl); adminUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: adminUrl.toString() });
  const name = `agora_scheduled_${randomUUID().replaceAll("-", "")}_test`;
  const databaseUrl = new URL(testUrl); databaseUrl.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const pool = new Pool({ connectionString: databaseUrl.toString() });
  const database = createDatabaseClient(databaseUrl.toString());
  try {
    const root = resolve(__dirname, "../../prisma/migrations");
    for (const entry of (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      await pool.query(await readFile(resolve(root, entry.name, "migration.sql"), "utf8"));
    }
    const organizationId = randomUUID(), userId = randomUUID(), unitId = randomUUID();
    await database.prisma.organization.create({ data: { id: organizationId, name: "Scheduled fixture" } });
    await database.prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await database.prisma.membership.create({ data: { id: randomUUID(), organizationId, unitId, userId, type: "OWNER" } });
    await callback({ database, pool, organizationId, userId });
  } finally {
    await database.disconnect(); await pool.end();
    try { await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
  }
}

async function motion({ pool, organizationId }: Fixture, status = "PUBLISHED", id = randomUUID()) {
  await pool.query(`INSERT INTO motions (id, organization_id, status, vote_type, passing_threshold, quorum_threshold, opens_at, closes_at)
    VALUES ($1, $2, $3, 'OWNER_VOTING', 0.5, 0.5, clock_timestamp() - interval '1 minute', clock_timestamp() + interval '1 hour')`,
  [id, organizationId, status]);
  return id;
}

async function waitBlocked(pool: Pool, blocker: PoolClient) {
  const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await pool.query<{ waiting: boolean }>("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting", [pid]);
    if (result.rows[0]!.waiting) return;
    await delay(10);
  }
  throw new Error("Expected scheduled preparation lock wait");
}

test("scheduled discovery and locked preparation exclude future, expired, draft and cancelled motions", async () => {
  await fixture(async (f) => {
    const due = await motion(f), future = await motion(f), expired = await motion(f), draft = await motion(f, "DRAFT"), cancelled = await motion(f);
    await f.pool.query("UPDATE motions SET opens_at = clock_timestamp() + interval '1 hour' WHERE id = $1", [future]);
    await f.pool.query("UPDATE motions SET closes_at = clock_timestamp() WHERE id = $1", [expired]);
    await f.pool.query("UPDATE motions SET cancel_reason = 'stop', cancelled_at = clock_timestamp(), cancelled_by_user_id = $2 WHERE id = $1", [cancelled, f.userId]);
    const repository = createMotionsRepository(f.database.prisma);
    assert.deepEqual(await repository.listDueOpenCandidates(100), [due]);
    for (const id of [future, expired, draft, cancelled, randomUUID()]) {
      assert.equal(await repository.prepareScheduledOpen(id), "skipped");
    }
    const before = (await f.pool.query<{ now: Date }>("SELECT date_trunc('milliseconds', clock_timestamp()) AS now")).rows[0]!.now;
    assert.equal(await repository.prepareScheduledOpen(due), "created");
    const snapshot = await f.database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId: due } });
    const after = (await f.pool.query<{ now: Date }>("SELECT date_trunc('milliseconds', clock_timestamp()) AS now")).rows[0]!.now;
    assert.ok(snapshot.frozenAt >= before && snapshot.frozenAt <= after);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: due } })).status, "PUBLISHED");
    assert.equal(await f.database.prisma.motionStatusTransition.count(), 0);
    assert.equal(await f.database.prisma.motionCommand.count(), 1);
    assert.deepEqual(await repository.listDueOpenCandidates(100), []);
    await assert.rejects(repository.listDueOpenCandidates(101));
    await assert.rejects(repository.listDueOpenCandidates(1, "bad"));
  });
});

test("concurrent preparation and restarted schedulers retain exactly one snapshot and OPEN command", async () => {
  await fixture(async (f) => {
    const id = await motion(f);
    const first = createMotionsRepository(f.database.prisma), second = createMotionsRepository(f.database.prisma);
    assert.deepEqual((await Promise.all([first.prepareScheduledOpen(id), second.prepareScheduledOpen(id)])).sort(), ["created", "existing"]);
    const original = await f.database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId: id } });
    const restarted = createScheduledOpenService({ repository: second, logger, enabled: true });
    assert.equal((await restarted.runOnce()).scanned, 0);
    await restarted.stop();
    assert.equal(await second.prepareScheduledOpen(id), "existing");
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: id, type: "OPEN" } }), 1);
    assert.deepEqual(await f.database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId: id } }), original);
  });
});

test("cancellation committed while preparation waits prevents a stale OPEN enqueue", async () => {
  await fixture(async (f) => {
    const id = await motion(f), blocker = await f.pool.connect();
    let preparing: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [id]);
      preparing = createMotionsRepository(f.database.prisma).prepareScheduledOpen(id);
      void preparing.catch(() => {});
      await waitBlocked(f.pool, blocker);
      await blocker.query("UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = $1", [id]);
      await blocker.query("COMMIT");
      assert.equal(await preparing, "skipped");
      assert.equal(await f.database.prisma.motionCommand.count(), 0);
      assert.equal(await f.database.prisma.motionRosterSnapshot.count(), 0);
    } finally {
      await blocker.query("ROLLBACK"); await preparing?.catch(() => {}); blocker.release();
    }
  });
});

test("schedule is rechecked after a motion-lock wait", async () => {
  await fixture(async (f) => {
    const id = await motion(f), blocker = await f.pool.connect();
    let preparing: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [id]);
      preparing = createMotionsRepository(f.database.prisma).prepareScheduledOpen(id);
      void preparing.catch(() => {});
      await waitBlocked(f.pool, blocker);
      await blocker.query("UPDATE motions SET closes_at = clock_timestamp() WHERE id = $1", [id]);
      await blocker.query("COMMIT");
      assert.equal(await preparing, "skipped");
      assert.equal(await f.database.prisma.motionCommand.count(), 0);
    } finally {
      await blocker.query("ROLLBACK"); await preparing?.catch(() => {}); blocker.release();
    }
  });
});

test("bounded scheduled contention leaves no artifacts and a later pass recovers", async () => {
  await fixture(async (f) => {
    const id = await motion(f), blocker = await f.pool.connect();
    const repository = createMotionsRepository(f.database.prisma, { lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 500 } });
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [id]);
      await assert.rejects(repository.prepareScheduledOpen(id), UserLifecycleTimeoutError);
      assert.equal(await f.database.prisma.motionRosterSnapshot.count(), 0);
      assert.equal(await f.database.prisma.motionCommand.count(), 0);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    assert.equal(await repository.prepareScheduledOpen(id), "created");
  });
});

test("a user-lock wait cannot enqueue a window that expired during roster preparation", async () => {
  await fixture(async (f) => {
    const id = await motion(f), blocker = await f.pool.connect();
    let preparing: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [f.userId]);
      await f.pool.query("UPDATE motions SET closes_at = clock_timestamp() + interval '1 second' WHERE id = $1", [id]);
      preparing = createMotionsRepository(f.database.prisma).prepareScheduledOpen(id);
      void preparing.catch(() => {});
      await waitBlocked(f.pool, blocker);
      await blocker.query("SELECT pg_sleep(1.1)");
      await blocker.query("COMMIT");
      assert.equal(await preparing, "skipped");
      assert.equal(await f.database.prisma.motionRosterSnapshot.count(), 0);
      assert.equal(await f.database.prisma.motionCommand.count(), 0);
    } finally {
      await blocker.query("ROLLBACK"); await preparing?.catch(() => {}); blocker.release();
    }
  });
});

test("a failed OPEN insert rolls back its roster and is rediscovered after restart", async () => {
  await fixture(async (f) => {
    const id = await motion(f);
    const repository = createMotionsRepository(f.database.prisma);
    await f.pool.query(`CREATE FUNCTION reject_scheduled_command() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test rejection'; END $$;
      CREATE TRIGGER reject_scheduled_command BEFORE INSERT ON motion_commands FOR EACH ROW EXECUTE FUNCTION reject_scheduled_command()`);
    await assert.rejects(repository.prepareScheduledOpen(id));
    assert.equal(await f.database.prisma.motionRosterSnapshot.count(), 0);
    assert.equal(await f.database.prisma.motionCommand.count(), 0);
    assert.deepEqual(await repository.listDueOpenCandidates(10), [id]);
    await f.pool.query("DROP TRIGGER reject_scheduled_command ON motion_commands");
    const restarted = createScheduledOpenService({ repository, logger, enabled: true });
    assert.equal((await restarted.runOnce()).created, 1);
    await restarted.stop();
  });
});

test("expiry during command insertion rolls back both artifacts", async () => {
  await fixture(async (f) => {
    const id = await motion(f);
    await f.pool.query(`CREATE FUNCTION pause_scheduled_command() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_sleep(1.1); RETURN NEW; END $$;
      CREATE TRIGGER pause_scheduled_command BEFORE INSERT ON motion_commands FOR EACH ROW EXECUTE FUNCTION pause_scheduled_command()`);
    await f.pool.query("UPDATE motions SET closes_at = clock_timestamp() + interval '1 second' WHERE id = $1", [id]);
    assert.equal(await createMotionsRepository(f.database.prisma).prepareScheduledOpen(id), "skipped");
    assert.equal(await f.database.prisma.motionRosterSnapshot.count(), 0);
    assert.equal(await f.database.prisma.motionCommand.count(), 0);
  });
});

test("an invalid earlier roster does not starve a later due motion", async () => {
  await fixture(async (f) => {
    const ids = [randomUUID(), randomUUID()].sort();
    await motion(f, "PUBLISHED", ids[0]); await motion(f, "PUBLISHED", ids[1]);
    await f.pool.query("UPDATE motions SET passing_threshold = 0 WHERE id = $1", [ids[0]]);
    const service = createScheduledOpenService({ repository: createMotionsRepository(f.database.prisma), logger, enabled: true, batchSize: 1 });
    assert.equal((await service.runOnce()).failed, 1);
    assert.equal((await service.runOnce()).created, 1);
    assert.equal((await service.runOnce()).scanned, 0);
    assert.equal((await service.runOnce()).failed, 1);
    await service.stop();
  });
});
