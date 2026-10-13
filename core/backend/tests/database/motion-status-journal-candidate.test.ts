import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";

import { Pool } from "pg";

import { getPostgresErrorCode } from "../../src/database/errors";
import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { withMotionStatusActor } from "../../src/modules/motions/status-actor";

const url = process.env.TEST_DATABASE_URL;
if (!url || !decodeURIComponent(new URL(url).pathname.slice(1)).endsWith("_test")) {
  throw new Error("Journal candidate tests require TEST_DATABASE_URL ending in _test");
}
const testUrl = new URL(url);
const adminUrl = new URL(testUrl);
adminUrl.pathname = "/postgres";
const adminPool = new Pool({ connectionString: adminUrl.toString() });
const migrationsRoot = resolve(__dirname, "../../prisma/migrations");
const candidatePath = resolve(__dirname, "../helpers/motion-status-journal-candidate.sql");
const txHash = "ab".repeat(32);

after(async () => { await adminPool.end(); });

interface Fixture { pool: Pool; database: DatabaseClient }
interface Event { id: string; previous_status: string | null; new_status: string | null; actor_user_id: string | null; changed_at: string }

async function withDatabase(
  callback: (fixture: Fixture) => Promise<void>,
  install = true,
): Promise<void> {
  const name = `agora_journal_${randomUUID().replaceAll("-", "")}_test`;
  const databaseUrl = new URL(testUrl);
  databaseUrl.pathname = `/${name}`;
  await adminPool.query(`CREATE DATABASE "${name}"`);
  const pool = new Pool({ connectionString: databaseUrl.toString(), max: 5 });
  const database = createDatabaseClient(databaseUrl.toString());
  try {
    const entries = await readdir(migrationsRoot, { withFileTypes: true });
    for (const entry of entries.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      await pool.query(await readFile(resolve(migrationsRoot, entry.name, "migration.sql"), "utf8"));
    }
    if (install) await pool.query(await readFile(candidatePath, "utf8"));
    await callback({ pool, database });
  } finally {
    await database.disconnect();
    await pool.end();
    // The generated identifier is local to this case; no production trigger
    // disabling or history deletion is needed to remove the disposable DB.
    await adminPool.query(`DROP DATABASE "${name}"`);
  }
}

async function seed(pool: Pool, status: string | null = "DRAFT") {
  const userId = randomUUID(), organizationId = randomUUID(), motionId = randomUUID();
  await pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'candidate-hash')", [userId, `${userId}@example.test`]);
  await pool.query("INSERT INTO organizations (id, name) VALUES ($1, 'Journal candidate')", [organizationId]);
  await pool.query("INSERT INTO motions (id, organization_id, status) VALUES ($1, $2, $3)", [motionId, organizationId, status]);
  return { userId, organizationId, motionId };
}

async function events(pool: Pool, motionId: string): Promise<Event[]> {
  return (await pool.query<Event>(
    "SELECT id::text, previous_status::text, new_status::text, actor_user_id, changed_at::text FROM motion_status_transitions WHERE motion_id = $1 ORDER BY id",
    [motionId],
  )).rows;
}

async function openFixture(fixture: Fixture, existing?: Awaited<ReturnType<typeof seed>>) {
  const item = existing ?? await seed(fixture.pool, "PUBLISHED");
  const unitId = randomUUID();
  await fixture.database.prisma.unit.create({ data: { id: unitId, organizationId: item.organizationId, number: "J1" } });
  await fixture.database.prisma.membership.create({ data: { id: randomUUID(), userId: item.userId, organizationId: item.organizationId, unitId, type: "OWNER" } });
  await fixture.database.prisma.motion.update({ where: { id: item.motionId }, data: { voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000" } });
  await createMotionsRepository(fixture.database.prisma).freezeRosterAndEnqueueOpen({ motionId: item.motionId, frozenAt: new Date() });
  const delivery = createMotionDeliveryRepository(fixture.database.prisma);
  const [claim] = await delivery.claimPending(1, 120);
  assert.ok(claim);
  assert.equal(await delivery.beginDispatch(claim), true);
  return { ...item, delivery, claim };
}

const code = (expected: string) => (error: unknown) => getPostgresErrorCode(error) === expected;

test("candidate records actual changes, NULL history and one database timestamp without creation/no-op rows", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId } = await seed(pool, null);
    assert.deepEqual(await events(pool, motionId), []);
    await pool.query("UPDATE motions SET status = NULL WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET title = 'Editable draft' WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET status = 'OPEN' WHERE id = $1", [randomUUID()]);
    assert.deepEqual(await events(pool, motionId), []);
    await pool.query("UPDATE motions SET status = 'DRAFT' WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET status = 'DRAFT' WHERE id = $1", [motionId]);
    const [entry] = await events(pool, motionId);
    assert.ok(entry);
    assert.equal(entry.previous_status, null); assert.equal(entry.new_status, "DRAFT");
    assert.equal(entry.actor_user_id, null);
    assert.equal((await events(pool, motionId)).length, 1);
    assert.equal((await pool.query("SELECT updated_at = (SELECT changed_at FROM motion_status_transitions WHERE motion_id = $1) AS same FROM motions WHERE id = $1", [motionId])).rows[0].same, true);
    await pool.query("UPDATE motions SET status = NULL WHERE id = $1", [motionId]);
    assert.equal((await events(pool, motionId))[1]!.new_status, null);
  });
});

test("candidate journal is immutable and has restrictive actor/motion FKs", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    await database.prisma.$transaction((tx) => withMotionStatusActor(tx, userId, () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`));
    const [entry] = await events(pool, motionId);
    assert.ok(entry);
    await assert.rejects(pool.query("UPDATE motion_status_transitions SET actor_user_id = NULL WHERE id = $1", [entry.id]), code("55000"));
    await assert.rejects(pool.query("UPDATE motion_status_transitions SET new_status = new_status WHERE id = $1", [entry.id]), code("55000"));
    await assert.rejects(pool.query("DELETE FROM motion_status_transitions WHERE id = $1", [entry.id]), code("55000"));
    await assert.rejects(pool.query("DELETE FROM motions WHERE id = $1", [motionId]), code("23503"));
    await assert.rejects(pool.query("DELETE FROM users WHERE id = $1", [userId]), code("23503"));
    assert.deepEqual(await events(pool, motionId), [entry]);
  });
});

test("candidate actor context restores nested workers, JS failures and subsequent transactions", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    let firstBackend: number | undefined;
    await database.prisma.$transaction(async (tx) => {
      firstBackend = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::integer AS pid`)[0]!.pid;
      await withMotionStatusActor(tx, userId, async () => {
        await tx.$executeRaw`UPDATE motions SET status = 'IN_PROGRESS' WHERE id = ${motionId}::uuid`;
        await withMotionStatusActor(tx, null, () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`);
        await tx.$executeRaw`UPDATE motions SET status = 'OPEN' WHERE id = ${motionId}::uuid`;
      });
      const failure = new Error("operation failed before SQL");
      await assert.rejects(withMotionStatusActor(tx, userId, async () => { throw failure; }), (error) => error === failure);
      const setting = await tx.$queryRaw<Array<{ actor: string | null }>>`SELECT current_setting('agora.motion_status_actor', true) AS actor`;
      assert.ok(setting[0]?.actor === "" || setting[0]?.actor === null);
      await tx.$executeRaw`UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = ${motionId}::uuid`;
    });
    assert.deepEqual((await events(pool, motionId)).map((entry) => entry.actor_user_id), [userId, null, userId, null]);
    await database.prisma.$transaction(async (tx) => {
      const backend = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::integer AS pid`)[0]!.pid;
      assert.equal(backend, firstBackend, "check context on the reused database connection");
      const setting = await tx.$queryRaw<Array<{ actor: string | null }>>`SELECT current_setting('agora.motion_status_actor', true) AS actor`;
      assert.ok(setting[0]?.actor === "" || setting[0]?.actor === null);
    });
  });
});

test("candidate invalid actor FK preserves the SQL error and rolls back status/context", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId } = await seed(pool);
    await assert.rejects(database.prisma.$transaction((tx) => withMotionStatusActor(tx, randomUUID(), () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`)), code("23503"));
    assert.equal((await pool.query("SELECT status FROM motions WHERE id = $1", [motionId])).rows[0].status, "DRAFT");
    assert.deepEqual(await events(pool, motionId), []);
    await database.prisma.$transaction((tx) => withMotionStatusActor(tx, null, () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`));
    assert.equal((await events(pool, motionId))[0]!.actor_user_id, null);
  });
});

test("candidate journal attribution survives actual Core account erasure", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    await database.prisma.$transaction((tx) => withMotionStatusActor(tx, userId, () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`));
    const before = await events(pool, motionId);
    assert.equal(await createAuthRepository(database.prisma).eraseAccount({ userId, eventId: randomUUID(), passwordHash: "candidate-hash" }), "erased");
    const user = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(user.email, null); assert.equal(user.passwordHash, null); assert.ok(user.anonymizedAt !== null);
    assert.deepEqual(await events(pool, motionId), before);
  });
});

test("candidate OPEN completion journals once through the unchanged fence; exact replay adds nothing", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash }, 1)).applied, true);
    const before = await events(fixture.pool, motionId);
    assert.deepEqual(before.map((entry) => [entry.previous_status, entry.new_status, entry.actor_user_id]), [["PUBLISHED", "OPEN", null]]);
    await delivery.requeueTerminal(claim.commandId);
    const [replay] = await delivery.claimPending(1, 120); assert.ok(replay);
    await delivery.beginDispatch(replay);
    assert.equal((await delivery.applyResult(replay, { kind: "success", txHash }, 1)).applied, true);
    assert.deepEqual(await events(fixture.pool, motionId), before);
  });
});

test("candidate competing completions produce one journal row", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    const results = await Promise.all([
      delivery.applyResult(claim, { kind: "success", txHash }, 1),
      delivery.applyResult(claim, { kind: "success", txHash }, 1),
    ]);
    assert.deepEqual(results.map((result) => result.applied).sort(), [false, true]);
    assert.equal((await events(fixture.pool, motionId)).length, 1);
  });
});

test("candidate retry/operator/conflict outcomes do not journal a motion transition", async () => {
  for (const kind of ["retry", "operator", "conflict"] as const) {
    await withDatabase(async (fixture) => {
      const { motionId, delivery, claim } = await openFixture(fixture);
      assert.equal((await delivery.applyResult(claim, { kind, errorCode: kind === "retry" ? "anchor_incomplete" : kind === "operator" ? "http_500" : "different_roster" }, 1)).applied, true);
      assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
      assert.deepEqual(await events(fixture.pool, motionId), []);
    });
  }
});

test("candidate successful replay preserves a newer closed state and its journal", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    await delivery.applyResult(claim, { kind: "success", txHash }, 1);
    await fixture.pool.query("UPDATE motions SET status = 'CLOSED_YES' WHERE id = $1", [motionId]);
    const before = await events(fixture.pool, motionId);
    await delivery.requeueTerminal(claim.commandId);
    const [replay] = await delivery.claimPending(1, 120); assert.ok(replay);
    await delivery.beginDispatch(replay);
    assert.equal((await delivery.applyResult(replay, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "CLOSED_YES");
    assert.deepEqual(await events(fixture.pool, motionId), before);
  });
});

test("candidate journal INSERT failure rolls back receipt, completion, observation and motion", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    await fixture.pool.query("ALTER TABLE motion_status_transitions ADD CONSTRAINT reject_candidate_entry CHECK (false)");
    await assert.rejects(delivery.applyResult(claim, { kind: "success", txHash }, 1), code("23514"));
    const command = await fixture.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: claim.commandId } });
    assert.equal(command.status, "PENDING"); assert.equal(command.providerTxHash, null);
    assert.equal(command.completedAt, null); assert.equal(command.leaseToken, claim.leaseToken);
    const attempt = await fixture.database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim.leaseToken } });
    assert.equal(attempt.state, "DISPATCHING"); assert.equal(attempt.observedAt, null);
    assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    assert.deepEqual(await events(fixture.pool, motionId), []);
    await fixture.pool.query("ALTER TABLE motion_status_transitions DROP CONSTRAINT reject_candidate_entry");
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await events(fixture.pool, motionId)).length, 1);
  });
});

test("candidate durable cancel intent suppresses promotion without a journal entry", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    await fixture.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId, type: "CANCEL", createdAt: new Date() } });
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    assert.deepEqual(await events(fixture.pool, motionId), []);
  });
});

test("candidate records existing cancelled OPEN reconciliation without inventing metadata", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    assert.equal((await delivery.applyResult(claim, { kind: "cancelled", errorCode: "motion_cancelled" }, 1)).applied, true);
    const motion = await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    assert.equal(motion.status, "CANCELLED_BY_ADMIN");
    assert.equal(motion.cancelReason, null); assert.equal(motion.cancelledAt, null); assert.equal(motion.cancelledByUserId, null);
    assert.deepEqual((await events(fixture.pool, motionId)).map((entry) => [entry.previous_status, entry.new_status, entry.actor_user_id]), [["PUBLISHED", "CANCELLED_BY_ADMIN", null]]);
    // Compatibility with the existing path is proven here; final NULL/write-once
    // cancellation enforcement remains an owner decision, not this fixture.
  });
});

test("candidate expiry after waiting for the motion lock prevents journaling", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    const blocker = await fixture.pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [motionId]);
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      const completion = delivery.applyResult(claim, { kind: "success", txHash }, 1);
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await fixture.pool.query("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]);
        if (result.rows[0].count > 0) { waiting = true; break; }
        await delay(10);
      }
      assert.ok(waiting, "completion waits for the domain lock");
      await blocker.query("UPDATE motion_commands SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [claim.commandId]);
      await blocker.query("COMMIT");
      assert.equal((await completion).applied, false);
      assert.deepEqual(await events(fixture.pool, motionId), []);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  });
});

test("candidate historical reads use recorded evidence and database precision", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId } = await seed(pool, "PUBLISHED");
    await pool.query("UPDATE motions SET status = 'OPEN' WHERE id = $1", [motionId]);
    const cutoff = (await pool.query("SELECT clock_timestamp()::text AS time")).rows[0].time as string;
    await pool.query("SELECT pg_sleep(0.01)");
    await pool.query("UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = $1", [motionId]);
    const at = async (time: string) => (await pool.query("SELECT new_status FROM motion_status_transitions WHERE motion_id = $1 AND changed_at <= $2::timestamptz ORDER BY id DESC LIMIT 1", [motionId, time])).rows[0]?.new_status ?? null;
    assert.equal(await at("2000-01-01T00:00:00Z"), null, "pre-journal history stays unknown");
    assert.equal(await at(cutoff), "OPEN");
    assert.equal(await at((await pool.query("SELECT clock_timestamp()::text AS time")).rows[0].time), "CANCELLED_BY_ADMIN");
    const rows = await events(pool, motionId);
    assert.equal(rows[1]!.previous_status, rows[0]!.new_status);
    assert.ok(BigInt(rows[1]!.id) > BigInt(rows[0]!.id));
  });
});

test("candidate installation preserves legacy rows and creates no synthetic transitions", async () => {
  await withDatabase(async ({ pool, database }) => {
    const legacy = await seed(pool, "PUBLISHED");
    const { motionId, userId } = legacy;
    const laterFreeze = await seed(pool, "PUBLISHED");
    await pool.query("UPDATE motions SET cancel_reason = 'Legacy intent', cancelled_by_user_id = $2 WHERE id = $1", [motionId, userId]);
    const opened = await openFixture({ pool, database }, legacy);
    const before = (await pool.query("SELECT row_to_json(motions) AS row FROM motions WHERE id = $1", [motionId])).rows[0].row;
    const commandBefore = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: opened.claim.commandId } });
    const snapshotBefore = await database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId } });
    await pool.query(await readFile(candidatePath, "utf8"));
    assert.deepEqual((await pool.query("SELECT row_to_json(motions) AS row FROM motions WHERE id = $1", [motionId])).rows[0].row, before);
    assert.deepEqual(await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: opened.claim.commandId } }), commandBefore);
    assert.deepEqual(await database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId } }), snapshotBefore);
    assert.deepEqual(await events(pool, motionId), []);
    assert.equal((await opened.delivery.applyResult(opened.claim, { kind: "cancelled", errorCode: "motion_cancelled" }, 1)).applied, true);
    const cancelled = await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    assert.equal(cancelled.cancelReason, "Legacy intent"); assert.equal(cancelled.cancelledByUserId, userId); assert.equal(cancelled.cancelledAt, null);
    const afterInstall = await openFixture({ pool, database }, laterFreeze);
    assert.deepEqual(await events(pool, laterFreeze.motionId), []);
    assert.equal((await afterInstall.delivery.applyResult(afterInstall.claim, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await events(pool, laterFreeze.motionId))[0]!.previous_status, "PUBLISHED");
  }, false);
});

test("candidate samples transition time after a real row-lock wait", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId } = await seed(pool);
    const blocker = await pool.connect();
    let updating: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [motionId]);
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      updating = pool.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [motionId]);
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await pool.query("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]);
        if (result.rows[0].count > 0) { waiting = true; break; }
        await delay(10);
      }
      assert.ok(waiting);
      const releaseBoundary = (await blocker.query("SELECT clock_timestamp()::text AS time")).rows[0].time as string;
      await blocker.query("COMMIT");
      await updating;
      assert.equal((await pool.query("SELECT changed_at >= $2::timestamptz AS fresh FROM motion_status_transitions WHERE motion_id = $1", [motionId, releaseBoundary])).rows[0].fresh, true);
    } finally {
      await blocker.query("ROLLBACK"); blocker.release();
      await updating?.catch(() => {});
    }
  });
});

test("candidate bounded DDL lock failure leaves no partial schema and is retryable", async () => {
  await withDatabase(async ({ pool }) => {
    const blocker = await pool.connect(), installer = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
      const sql = await readFile(candidatePath, "utf8");
      const bounded = sql.replace("interval '5 seconds'", "interval '0.1 seconds'");
      assert.notEqual(bounded, sql);
      await assert.rejects(installer.query(bounded), code("55P03"));
      await installer.query("ROLLBACK");
      assert.equal((await installer.query("SELECT to_regclass('motion_status_transitions') AS name")).rows[0].name, null);
      await blocker.query("COMMIT");
      await installer.query(sql);
      assert.equal((await installer.query("SELECT count(*)::integer AS count FROM motion_status_transitions")).rows[0].count, 0);
    } finally {
      await blocker.query("ROLLBACK"); blocker.release();
      await installer.query("ROLLBACK"); installer.release();
    }
  }, false);
});

test("candidate DDL failure rolls back its table and triggers", async () => {
  await withDatabase(async ({ pool }) => {
    const client = await pool.connect();
    try {
      const sql = (await readFile(candidatePath, "utf8")).replace("COMMIT;", "SELECT * FROM nonexistent_journal_candidate_table; COMMIT;");
      await assert.rejects(client.query(sql), code("42P01"));
      await client.query("ROLLBACK");
      assert.equal((await client.query("SELECT to_regclass('motion_status_transitions') AS name")).rows[0].name, null);
      assert.equal((await client.query("SELECT count(*)::integer AS count FROM pg_trigger WHERE tgname IN ('motions_stamp_status_transition', 'motions_record_status_transition')")).rows[0].count, 0);
    } finally { await client.query("ROLLBACK"); client.release(); }
  }, false);
});
