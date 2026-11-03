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
import { createMotionsRepository, InvalidFrozenRosterError } from "../../src/modules/motions/repository";
import { withMotionStatusActor } from "../../src/modules/motions/status-actor";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { publicationCandidateSql } from "../helpers/publication-sql";
import { syntheticDecisionAggregate } from "../helpers/decision-aggregate";

const url = process.env.TEST_DATABASE_URL;
if (!url || !decodeURIComponent(new URL(url).pathname.slice(1)).endsWith("_test")) {
  throw new Error("Journal tests require TEST_DATABASE_URL ending in _test");
}
const testUrl = new URL(url);
const adminUrl = new URL(testUrl);
adminUrl.pathname = "/postgres";
const adminPool = new Pool({ connectionString: adminUrl.toString() });
const migrationsRoot = resolve(__dirname, "../../prisma/migrations");
const journalMigration = "20261015100000_add_motion_status_journal";
const journalPath = resolve(migrationsRoot, journalMigration, "migration.sql");
const txHash = "ab".repeat(32);

after(async () => { await adminPool.end(); });

interface Fixture { pool: Pool; database: DatabaseClient }
interface Event { id: string; previous_status: string | null; new_status: string | null; actor_user_id: string | null; changed_at: string }

// Historical #170 migration probes deliberately retain their exact old schema.
async function withHistoricalDatabase(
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
      if (!install && entry.name >= journalMigration) continue;
      if (entry.name > journalMigration) continue;
      await pool.query(await readFile(resolve(migrationsRoot, entry.name, "migration.sql"), "utf8"));
    }
    await callback({ pool, database });
    assert.equal((await pool.query("SELECT count(*)::integer count FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'O'")).rows[0].count, 0);
  } finally {
    await database.disconnect();
    await pool.end();
    // The generated identifier is local to this case; no production trigger
    // disabling or history deletion is needed to remove the disposable DB.
    await adminPool.query(`DROP DATABASE "${name}"`);
  }
}

const runtimeDatabases = new WeakMap<Pool, DatabaseClient>();
async function withDatabase(callback: (fixture: Fixture) => Promise<void>): Promise<void> {
  const database = await createPublicationTestDatabase();
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 5 });
  runtimeDatabases.set(pool, database);
  try { await callback({ pool, database }); }
  finally { try { await pool.end(); } finally { await database.disconnect(); } }
}

async function withLegacyDatabase<T>(prepare: (fixture: Fixture) => Promise<T>, callback: (fixture: Fixture, legacy: T) => Promise<void>) {
  let legacy!: T;
  const database = await createPublicationTestDatabase(async (database) => {
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 5 });
    try { legacy = await prepare({ pool, database }); } finally { await pool.end(); }
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database), max: 5 });
  runtimeDatabases.set(pool, database);
  try { await callback({ pool, database }, legacy); }
  finally { try { await pool.end(); } finally { await database.disconnect(); } }
}

async function seed(pool: Pool, status: string | null = "DRAFT") {
  const userId = randomUUID(), organizationId = randomUUID(), motionId = randomUUID();
  await pool.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'journal-hash')", [userId, `${userId}@example.test`]);
  await pool.query("INSERT INTO organizations (id, name) VALUES ($1, 'Journal acceptance')", [organizationId]);
  const database = runtimeDatabases.get(pool);
  if (database) {
    if (status !== "DRAFT" && status !== "PUBLISHED" && status !== "OPEN") throw new Error("Legacy journal states must be seeded before upgrade");
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId, organizationId } });
    const opensAt = new Date(Date.now() + 3_600_000);
    await database.prisma.motion.create({ data: { id: motionId, organizationId, status: "DRAFT", title: "Journal runtime", description: "YES approves; NO keeps the current situation.", voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000", opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000), createdAt: new Date(), updatedAt: new Date(), createdByUserId: userId } });
    if (status !== "DRAFT") await createMotionPublicationRepository(database.prisma).publish(userId, motionId);
    if (status === "OPEN") await pool.query("UPDATE motions SET status = 'OPEN' WHERE id = $1", [motionId]);
  } else await pool.query("INSERT INTO motions (id, organization_id, status) VALUES ($1, $2, $3)", [motionId, organizationId, status]);
  return { userId, organizationId, motionId, history: database ? await events(pool, motionId) : [] };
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
  if (!runtimeDatabases.has(fixture.pool)) await fixture.database.prisma.motion.update({ where: { id: item.motionId }, data: { voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000", closesAt: new Date(Date.now() + 3_600_000) } });
  await createMotionsRepository(fixture.database.prisma).freezeRosterAndEnqueueOpen({ motionId: item.motionId, frozenAt: new Date() });
  const delivery = createMotionDeliveryRepository(fixture.database.prisma);
  const [claim] = await delivery.claimPending(1, 120);
  assert.ok(claim);
  assert.equal(await delivery.beginDispatch(claim), true);
  return { ...item, delivery, claim };
}

const code = (expected: string) => (error: unknown) => getPostgresErrorCode(error) === expected;

// Historical journal-upgrade fixtures must not run today's generated command
// client/outbox against a schema from before their columns/tables existed.
async function legacyOpenFixture(pool: Pool, existing?: Awaited<ReturnType<typeof seed>>) {
  const item = existing ?? await seed(pool, "PUBLISHED");
  const unitId=randomUUID(), rosterUnitId=randomUUID(), commandId=randomUUID();
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO units(id,organization_id,number) VALUES ($1,$2,'Legacy')",[unitId,item.organizationId]);
    await client.query("INSERT INTO motion_roster_snapshots(motion_id,organization_id,passing_threshold,quorum_basis,quorum_threshold,frozen_at) VALUES ($1,$2,0.5,'headcount',0.5,clock_timestamp())",[item.motionId,item.organizationId]);
    await client.query("INSERT INTO motion_roster_units(id,motion_id,unit_id,weight) VALUES ($1,$2,$3,1)",[rosterUnitId,item.motionId,unitId]);
    await client.query("INSERT INTO motion_roster_authorizations(id,roster_unit_id,user_id) VALUES ($1,$2,$3)",[randomUUID(),rosterUnitId,item.userId]);
    await client.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES ($1,$2,'open',clock_timestamp())",[commandId,item.motionId]);
    await client.query("COMMIT");
  } finally {await client.query("ROLLBACK");client.release();}
  return {...item,commandId};
}

test("journal records actual changes, NULL history and one database timestamp without creation/no-op rows", async () => {
  await withLegacyDatabase(({ pool }) => seed(pool, null), async ({ pool }, { motionId }) => {
    assert.deepEqual(await events(pool, motionId), []);
    await pool.query("UPDATE motions SET status = NULL WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET title = 'Editable draft' WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET status = 'OPEN' WHERE id = $1", [randomUUID()]);
    assert.deepEqual(await events(pool, motionId), []);
    await pool.query("UPDATE motions SET status = 'IN_PROGRESS' WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET status = 'IN_PROGRESS' WHERE id = $1", [motionId]);
    const [entry] = await events(pool, motionId);
    assert.ok(entry);
    assert.equal(entry.previous_status, null); assert.equal(entry.new_status, "IN_PROGRESS");
    assert.equal(entry.actor_user_id, null);
    assert.equal((await events(pool, motionId)).length, 1);
    assert.equal((await pool.query("SELECT updated_at = (SELECT changed_at FROM motion_status_transitions WHERE motion_id = $1) AS same FROM motions WHERE id = $1", [motionId])).rows[0].same, true);
    await pool.query("UPDATE motions SET status = NULL WHERE id = $1", [motionId]);
    assert.equal((await events(pool, motionId))[1]!.new_status, null);
  });
});

test("journal is immutable and preserves referenced actor/motion identities", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    await createMotionPublicationRepository(database.prisma).publish(userId, motionId);
    const [entry] = await events(pool, motionId);
    assert.ok(entry);
    await assert.rejects(pool.query("UPDATE motion_status_transitions SET actor_user_id = NULL WHERE id = $1", [entry.id]), code("55000"));
    await assert.rejects(pool.query("UPDATE motion_status_transitions SET new_status = new_status WHERE id = $1", [entry.id]), code("55000"));
    await assert.rejects(pool.query("DELETE FROM motion_status_transitions WHERE id = $1", [entry.id]), code("55000"));
    await assert.rejects(pool.query("DELETE FROM motions WHERE id = $1", [motionId]), code("55000"));
    await assert.rejects(pool.query("DELETE FROM users WHERE id = $1", [userId]), code("23503"));
    assert.deepEqual(await events(pool, motionId), [entry]);
  });
});

test("journal actor context restores nested workers, JS failures and subsequent transactions", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool, "PUBLISHED");
    await database.prisma.$transaction((tx) => syntheticDecisionAggregate(tx, motionId));
    let firstBackend: number | undefined;
    await database.prisma.$transaction(async (tx) => {
      firstBackend = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::integer AS pid`)[0]!.pid;
      await withMotionStatusActor(tx, userId, async () => {
        await tx.$executeRaw`UPDATE motions SET status = 'OPEN' WHERE id = ${motionId}::uuid`;
        await withMotionStatusActor(tx, null, () => tx.$executeRaw`UPDATE motions SET status = 'SEAL_IN_PROGRESS' WHERE id = ${motionId}::uuid`);
        await tx.$executeRaw`UPDATE motions SET status = 'SEAL_FAILED' WHERE id = ${motionId}::uuid`;
      });
      const failure = new Error("operation failed before SQL");
      await assert.rejects(withMotionStatusActor(tx, userId, async () => { throw failure; }), (error) => error === failure);
      const setting = await tx.$queryRaw<Array<{ actor: string | null }>>`SELECT current_setting('agora.motion_status_actor', true) AS actor`;
      assert.ok(setting[0]?.actor === "" || setting[0]?.actor === null);
      await tx.$executeRaw`UPDATE motions SET status = 'CLOSED_YES' WHERE id = ${motionId}::uuid`;
    });
    assert.deepEqual((await events(pool, motionId)).map((entry) => entry.actor_user_id), [userId, userId, null, userId, null]);
    await database.prisma.$transaction(async (tx) => {
      const backend = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::integer AS pid`)[0]!.pid;
      assert.equal(backend, firstBackend, "check context on the reused database connection");
      const setting = await tx.$queryRaw<Array<{ actor: string | null }>>`SELECT current_setting('agora.motion_status_actor', true) AS actor`;
      assert.ok(setting[0]?.actor === "" || setting[0]?.actor === null);
    });
  });
});

test("journal invalid actor FK preserves the SQL error and rolls back status/context", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    await assert.rejects(database.prisma.$transaction((tx) => withMotionStatusActor(tx, randomUUID(), () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`)), code("23503"));
    assert.equal((await pool.query("SELECT status FROM motions WHERE id = $1", [motionId])).rows[0].status, "DRAFT");
    assert.deepEqual(await events(pool, motionId), []);
    // New publication requires a publisher; a worker's NULL context is valid
    // for later completion, never a fabricated publication actor.
    await assert.rejects(database.prisma.$transaction((tx) => withMotionStatusActor(tx, null, () => tx.$executeRaw`UPDATE motions SET status = 'PUBLISHED' WHERE id = ${motionId}::uuid`)), code("23514"));
    assert.deepEqual(await events(pool, motionId), []);
    await createMotionPublicationRepository(database.prisma).publish(userId, motionId);
    await database.prisma.$transaction((tx) => withMotionStatusActor(tx, null, () => tx.$executeRaw`UPDATE motions SET status = 'OPEN' WHERE id = ${motionId}::uuid`));
    assert.deepEqual((await events(pool, motionId)).map((entry) => entry.actor_user_id), [userId, null]);
  });
});

test("journal attribution survives actual Core account erasure", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    await createMotionPublicationRepository(database.prisma).publish(userId, motionId);
    const before = await events(pool, motionId);
    const erased = await createAuthRepository(database.prisma).eraseAccount({ userId, eventId: randomUUID(), passwordHash: "journal-hash" });
    assert.notEqual(erased, "not-authorized");
    if (erased === "not-authorized") throw new Error("Synthetic erasure refused");
    assert.equal(erased.kind, "erased");
    const user = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.equal(user.email, null); assert.equal(user.passwordHash, null); assert.ok(user.anonymizedAt !== null);
    assert.deepEqual(await events(pool, motionId), before);
  });
});

test("OPEN completion journals once through the existing fence; exact replay adds nothing", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, userId, delivery, claim } = await openFixture(fixture);
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash }, 1)).applied, true);
    const before = await events(fixture.pool, motionId);
    assert.deepEqual(before.map((entry) => [entry.previous_status, entry.new_status, entry.actor_user_id]), [["DRAFT", "PUBLISHED", userId], ["PUBLISHED", "OPEN", null]]);
    await delivery.requeueTerminal(claim.commandId);
    const [replay] = await delivery.claimPending(1, 120); assert.ok(replay);
    await delivery.beginDispatch(replay);
    assert.equal((await delivery.applyResult(replay, { kind: "success", txHash }, 1)).applied, true);
    assert.deepEqual(await events(fixture.pool, motionId), before);
  });
});

test("competing completions produce one journal row", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim, history } = await openFixture(fixture);
    const results = await Promise.all([
      delivery.applyResult(claim, { kind: "success", txHash }, 1),
      delivery.applyResult(claim, { kind: "success", txHash }, 1),
    ]);
    assert.deepEqual(results.map((result) => result.applied).sort(), [false, true]);
    assert.equal((await events(fixture.pool, motionId)).length, history.length + 1);
    assert.deepEqual((await events(fixture.pool, motionId)).slice(0, history.length), history);
  });
});

test("retry/operator/conflict outcomes do not journal a motion transition", async () => {
  for (const kind of ["retry", "operator", "conflict"] as const) {
    await withDatabase(async (fixture) => {
      const { motionId, delivery, claim, history } = await openFixture(fixture);
      assert.equal((await delivery.applyResult(claim, { kind, errorCode: kind === "retry" ? "anchor_incomplete" : kind === "operator" ? "http_500" : "different_roster" }, 1)).applied, true);
      assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
      assert.deepEqual(await events(fixture.pool, motionId), history);
    });
  }
});

test("successful replay preserves a newer closed state and its journal", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim } = await openFixture(fixture);
    await delivery.applyResult(claim, { kind: "success", txHash }, 1);
    await fixture.database.prisma.$transaction(async (tx) => {
      await syntheticDecisionAggregate(tx, motionId);
      await tx.motion.update({ where: { id: motionId }, data: { status: "CLOSED_YES" } });
    });
    const before = await events(fixture.pool, motionId);
    await delivery.requeueTerminal(claim.commandId);
    const [replay] = await delivery.claimPending(1, 120); assert.ok(replay);
    await delivery.beginDispatch(replay);
    assert.equal((await delivery.applyResult(replay, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "CLOSED_YES");
    assert.deepEqual(await events(fixture.pool, motionId), before);
  });
});

test("journal INSERT failure rolls back receipt, completion, observation and motion", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim, history } = await openFixture(fixture);
    await fixture.pool.query("ALTER TABLE motion_status_transitions ADD CONSTRAINT reject_journal_entry CHECK (false) NOT VALID");
    await assert.rejects(delivery.applyResult(claim, { kind: "success", txHash }, 1), code("23514"));
    const command = await fixture.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: claim.commandId } });
    assert.equal(command.status, "PENDING"); assert.equal(command.providerTxHash, null);
    assert.equal(command.completedAt, null); assert.equal(command.leaseToken, claim.leaseToken);
    const attempt = await fixture.database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim.leaseToken } });
    assert.equal(attempt.state, "DISPATCHING"); assert.equal(attempt.observedAt, null);
    assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    assert.deepEqual(await events(fixture.pool, motionId), history);
    await fixture.pool.query("ALTER TABLE motion_status_transitions DROP CONSTRAINT reject_journal_entry");
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await events(fixture.pool, motionId)).length, history.length + 1);
  });
});

test("durable cancel intent suppresses promotion without a journal entry", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim, history } = await openFixture(fixture);
    await fixture.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId, type: "CANCEL", createdAt: new Date() } });
    assert.equal((await delivery.applyResult(claim, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    assert.deepEqual(await events(fixture.pool, motionId), history);
  });
});

test("cancelled OPEN reconciliation records a worker transition without inventing metadata", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, userId, delivery, claim } = await openFixture(fixture);
    assert.equal((await delivery.applyResult(claim, { kind: "cancelled", errorCode: "motion_cancelled" }, 1)).applied, true);
    const motion = await fixture.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    assert.equal(motion.status, "CANCELLED_BY_ADMIN");
    assert.equal(motion.cancelReason, null); assert.equal(motion.cancelledAt, null); assert.equal(motion.cancelledByUserId, null);
    assert.deepEqual((await events(fixture.pool, motionId)).map((entry) => [entry.previous_status, entry.new_status, entry.actor_user_id]), [["DRAFT", "PUBLISHED", userId], ["PUBLISHED", "CANCELLED_BY_ADMIN", null]]);
    await assert.rejects(fixture.pool.query("UPDATE motions SET cancel_reason = 'Backfill' WHERE id = $1", [motionId]), code("55000"));
    await assert.rejects(fixture.pool.query("UPDATE motions SET status = 'OPEN' WHERE id = $1", [motionId]), code("55000"));
  });
});

test("expiry after waiting for the motion lock prevents journaling", async () => {
  await withDatabase(async (fixture) => {
    const { motionId, delivery, claim, history } = await openFixture(fixture);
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
      assert.deepEqual(await events(fixture.pool, motionId), history);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  });
});

test("historical reads use recorded evidence and database precision", async () => {
  await withLegacyDatabase(({ pool }) => seed(pool, "PUBLISHED"), async ({ pool }, { motionId }) => {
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

test("journal migration preserves legacy rows and creates no synthetic transitions", async () => {
  await withHistoricalDatabase(async ({ pool, database }) => {
    const legacy = await seed(pool, "PUBLISHED");
    const { motionId, userId } = legacy;
    const laterFreeze = await seed(pool, "PUBLISHED");
    await pool.query("UPDATE motions SET cancel_reason = 'Legacy intent', cancelled_by_user_id = $2 WHERE id = $1", [motionId, userId]);
    const opened = await legacyOpenFixture(pool, legacy);
    const before = (await pool.query("SELECT row_to_json(motions) AS row FROM motions WHERE id = $1", [motionId])).rows[0].row;
    const commandBefore = (await pool.query("SELECT row_to_json(motion_commands) AS row FROM motion_commands WHERE id=$1",[opened.commandId])).rows[0].row;
    const snapshotBefore = await database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId } });
    await pool.query(await readFile(journalPath, "utf8"));
    assert.deepEqual((await pool.query("SELECT row_to_json(motions) AS row FROM motions WHERE id = $1", [motionId])).rows[0].row, before);
    assert.deepEqual((await pool.query("SELECT row_to_json(motion_commands) AS row FROM motion_commands WHERE id=$1",[opened.commandId])).rows[0].row, commandBefore);
    assert.deepEqual(await database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId } }), snapshotBefore);
    assert.deepEqual(await events(pool, motionId), []);
    // Only now upgrade to the current completion schema and run current code.
    await pool.query(await readFile(resolve(migrationsRoot,"20261022160000_open_confirmation_and_operator_cancel/migration.sql"),"utf8"));
    const delivery=createMotionDeliveryRepository(database.prisma);
    const [claim]=await delivery.claimPending(1,120);assert.ok(claim);await delivery.beginDispatch(claim);
    assert.equal((await delivery.applyResult(claim, { kind: "cancelled", errorCode: "motion_cancelled" }, 1)).applied, true);
    const cancelled = await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    assert.equal(cancelled.cancelReason, "Legacy intent"); assert.equal(cancelled.cancelledByUserId, userId); assert.equal(cancelled.cancelledAt, null);
    const afterInstall = await openFixture({ pool, database }, laterFreeze);
    assert.deepEqual(await events(pool, laterFreeze.motionId), []);
    assert.equal((await afterInstall.delivery.applyResult(afterInstall.claim, { kind: "success", txHash }, 1)).applied, true);
    assert.equal((await events(pool, laterFreeze.motionId))[0]!.previous_status, "PUBLISHED");
  }, false);
});

test("journal samples transition time after a real row-lock wait", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool);
    const blocker = await pool.connect();
    let updating: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [motionId]);
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      updating = createMotionPublicationRepository(database.prisma).publish(userId, motionId);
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

test("bounded journal migration lock failure leaves no partial schema and is retryable", async () => {
  await withHistoricalDatabase(async ({ pool }) => {
    const blocker = await pool.connect(), installer = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE users IN ACCESS EXCLUSIVE MODE");
      const sql = await readFile(journalPath, "utf8");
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

test("journal DDL failure rolls back its table and triggers", async () => {
  await withHistoricalDatabase(async ({ pool }) => {
    const client = await pool.connect();
    try {
      const sql = (await readFile(journalPath, "utf8")).replace("COMMIT;", "SELECT * FROM nonexistent_journal_test_table; COMMIT;");
      await assert.rejects(client.query(sql), code("42P01"));
      await client.query("ROLLBACK");
      assert.equal((await client.query("SELECT to_regclass('motion_status_transitions') AS name")).rows[0].name, null);
      assert.equal((await client.query("SELECT count(*)::integer AS count FROM pg_trigger WHERE tgname IN ('motions_stamp_status_transition', 'motions_record_status_transition')")).rows[0].count, 0);
    } finally { await client.query("ROLLBACK"); client.release(); }
  }, false);
});

test("only drafts can be deleted, including legacy motions without journal rows", async () => {
  await withLegacyDatabase(async ({ pool }) => {
    const statuses = (await pool.query<{ status: string }>("SELECT unnest(enum_range(NULL::motion_status))::text AS status")).rows.map((row) => row.status);
    const items = [];
    for (const status of [...statuses, null]) {
      items.push({ status, ...await seed(pool, status) });
    }
    return items;
  }, async ({ pool }, items) => {
    for (const { status, motionId } of items) {
      if (status === "DRAFT") {
        await pool.query("UPDATE motions SET title = 'Still editable' WHERE id = $1", [motionId]);
        await pool.query("DELETE FROM motions WHERE id = $1", [motionId]);
        assert.equal((await pool.query("SELECT count(*)::integer AS count FROM motions WHERE id = $1", [motionId])).rows[0].count, 0);
      } else {
        await assert.rejects(pool.query("DELETE FROM motions WHERE id = $1", [motionId]), code("55000"));
        await assert.rejects(pool.query("UPDATE motions SET status = 'DRAFT' WHERE id = $1", [motionId]), code("55000"));
      }
      assert.deepEqual(await events(pool, motionId), []);
    }
  });
});

test("new history cannot reference a draft and failed writes leave it deletable", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId, organizationId } = await seed(pool);
    await assert.rejects(pool.query("INSERT INTO motion_commands (id, motion_id, type, created_at) VALUES ($1, $2, 'seal', clock_timestamp())", [randomUUID(), motionId]), code("23514"));
    await assert.rejects(pool.query("INSERT INTO motion_roster_snapshots (motion_id, organization_id, passing_threshold, quorum_basis, quorum_threshold, frozen_at) VALUES ($1, $2, 0.5, 'headcount', 0.5, clock_timestamp())", [motionId, organizationId]), code("23514"));
    await assert.rejects(pool.query("INSERT INTO motion_status_transitions (motion_id, previous_status, new_status, changed_at) VALUES ($1, 'PUBLISHED', 'OPEN', clock_timestamp())", [motionId]), code("23514"));
    await assert.rejects(pool.query("INSERT INTO clauses (id, created_by_motion_id) VALUES ($1, $2)", [randomUUID(), motionId]), code("23514"));
    const clauseId = randomUUID();
    await pool.query("INSERT INTO clauses (id) VALUES ($1)", [clauseId]);
    await assert.rejects(pool.query("UPDATE clauses SET created_by_motion_id = $2 WHERE id = $1", [clauseId, motionId]), code("23514"));
    assert.deepEqual(await events(pool, motionId), []);
    await pool.query("DELETE FROM motions WHERE id = $1", [motionId]);
  });
});

test("legacy invalid draft history is preserved and still restricts deletion and extension", async () => {
  await withHistoricalDatabase(async (fixture) => {
    const { motionId, userId, organizationId } = await legacyOpenFixture(fixture.pool);
    // Before #170 this invalid legacy state was possible. Keep it as evidence,
    // rather than silently deleting history or rewriting its status on upgrade.
    await fixture.pool.query("UPDATE motions SET status = 'DRAFT' WHERE id = $1", [motionId]);
    const rosterUnit = await fixture.database.prisma.motionRosterUnit.findFirstOrThrow({ where: { motionId } });
    await fixture.pool.query(await readFile(journalPath, "utf8"));
    await fixture.pool.query(await publicationCandidateSql());
    await assert.rejects(fixture.pool.query("DELETE FROM motions WHERE id = $1", [motionId]), code("23503"));
    await assert.rejects(fixture.pool.query("INSERT INTO motion_roster_authorizations (id, roster_unit_id, user_id) VALUES ($1, $2, $3)", [randomUUID(), rosterUnit.id, userId]), code("23514"));
    const unitId = randomUUID();
    await fixture.pool.query("INSERT INTO units (id, organization_id, number) VALUES ($1, $2, 'Legacy-extra')", [unitId, organizationId]);
    await assert.rejects(fixture.pool.query("INSERT INTO motion_roster_units (id, motion_id, unit_id, weight) VALUES ($1, $2, $3, 1)", [randomUUID(), motionId, unitId]), code("23514"));
    assert.equal((await fixture.pool.query("SELECT status FROM motions WHERE id = $1", [motionId])).rows[0].status, "DRAFT");
    assert.deepEqual(await events(fixture.pool, motionId), []);
  }, false);
});

test("a complete cancellation request is write-once during PUBLISHED/OPEN, separate from status history", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId, userId, history } = await seed(pool, "PUBLISHED");
    const requestBefore = (await pool.query("SELECT clock_timestamp()::text AS time")).rows[0].time as string;
    await pool.query("UPDATE motions SET cancel_reason = 'Admin request', cancelled_at = clock_timestamp(), cancelled_by_user_id = $2 WHERE id = $1", [motionId, userId]);
    const requestAfter = (await pool.query("SELECT clock_timestamp()::text AS time")).rows[0].time as string;
    const metadata = async () => (await pool.query("SELECT cancel_reason, cancelled_at::text, cancelled_by_user_id FROM motions WHERE id = $1", [motionId])).rows[0];
    const original = await metadata();
    assert.equal((await pool.query("SELECT cancelled_at BETWEEN $2::timestamptz AND $3::timestamptz AS valid FROM motions WHERE id = $1", [motionId, requestBefore, requestAfter])).rows[0].valid, true);
    assert.deepEqual(await events(pool, motionId), history);
    for (const change of ["cancel_reason = 'Other'", "cancel_reason = NULL", "cancelled_at = cancelled_at + interval '1 second'", "cancelled_at = NULL", "cancelled_by_user_id = NULL"]) {
      await assert.rejects(pool.query(`UPDATE motions SET ${change} WHERE id = $1`, [motionId]), code("55000"));
    }
    await assert.rejects(pool.query("UPDATE motions SET cancelled_by_user_id = $2 WHERE id = $1", [motionId, randomUUID()]), code("55000"));
    await pool.query("UPDATE motions SET cancel_reason = cancel_reason, cancelled_at = cancelled_at, cancelled_by_user_id = cancelled_by_user_id WHERE id = $1", [motionId]);
    await pool.query("UPDATE motions SET status = 'OPEN' WHERE id = $1", [motionId]);
    await pool.query("SELECT pg_sleep(0.01)");
    await pool.query("UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = $1", [motionId]);
    assert.deepEqual(await metadata(), original);
    assert.deepEqual((await events(pool, motionId)).map((row) => [row.previous_status, row.new_status, row.actor_user_id]), [["DRAFT", "PUBLISHED", userId], ["PUBLISHED", "OPEN", null], ["OPEN", "CANCELLED_BY_ADMIN", null]]);
    assert.equal((await pool.query("SELECT max(changed_at) > (SELECT cancelled_at FROM motions WHERE id = $1) AS later FROM motion_status_transitions WHERE motion_id = $1", [motionId])).rows[0].later, true);
  });
});

test("new cancellation requests require all three fields in one update while PUBLISHED/OPEN", async () => {
  await withLegacyDatabase(async ({ pool }) => {
    const items = [];
    for (const status of ["DRAFT", "IN_PROGRESS", "CLOSED_YES", "CLOSED_NO", "SEAL_IN_PROGRESS", "SEAL_FAILED", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN", null]) items.push(await seed(pool, status));
    return items;
  }, async ({ pool }, items) => {
    const { motionId, userId, history } = await seed(pool, "OPEN");
    for (let mask = 1; mask < 7; mask++) {
      await assert.rejects(pool.query(`UPDATE motions SET
        cancel_reason = CASE WHEN ($2::integer & 1) <> 0 THEN 'Partial' END,
        cancelled_at = CASE WHEN ($2::integer & 2) <> 0 THEN clock_timestamp() END,
        cancelled_by_user_id = CASE WHEN ($2::integer & 4) <> 0 THEN $3::uuid END
        WHERE id = $1`, [motionId, mask, userId]), code("55000"));
      const row = (await pool.query("SELECT cancel_reason, cancelled_at, cancelled_by_user_id FROM motions WHERE id = $1", [motionId])).rows[0];
      assert.deepEqual(row, { cancel_reason: null, cancelled_at: null, cancelled_by_user_id: null });
    }
    await pool.query("UPDATE motions SET cancel_reason = 'Complete request', cancelled_at = clock_timestamp(), cancelled_by_user_id = $2 WHERE id = $1", [motionId, userId]);
    assert.deepEqual(await events(pool, motionId), history);
    for (const item of items) {
      for (const field of ["cancel_reason = 'Invalid'", "cancelled_at = clock_timestamp()", `cancelled_by_user_id = '${item.userId}'::uuid`]) {
        await assert.rejects(pool.query(`UPDATE motions SET ${field} WHERE id = $1`, [item.motionId]), code("55000"));
      }
      await assert.rejects(pool.query("UPDATE motions SET cancel_reason = 'Complete but wrong state', cancelled_at = clock_timestamp(), cancelled_by_user_id = $2 WHERE id = $1", [item.motionId, item.userId]), code("55000"));
    }
    await assert.rejects(pool.query("INSERT INTO motions (id, status, cancel_reason) VALUES ($1, 'PUBLISHED', 'Not a request')", [randomUUID()]), code("23514"));
    await assert.rejects(pool.query("INSERT INTO motions (id, status, cancelled_at) VALUES ($1, 'OPEN', clock_timestamp())", [randomUUID()]), code("23514"));
    await assert.rejects(pool.query("INSERT INTO motions (id, status, cancelled_by_user_id) VALUES ($1, 'OPEN', $2)", [randomUUID(), userId]), code("23514"));
  });
});

test("competing cancellation request writes keep one immutable request", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId, userId, history } = await seed(pool, "PUBLISHED");
    const otherUserId = randomUUID();
    await pool.query("INSERT INTO users (id, email) VALUES ($1, $2)", [otherUserId, `${otherUserId}@example.test`]);
    const results = await Promise.allSettled([
      pool.query("UPDATE motions SET cancel_reason = 'First', cancelled_at = clock_timestamp(), cancelled_by_user_id = $2 WHERE id = $1", [motionId, userId]),
      pool.query("UPDATE motions SET cancel_reason = 'Second', cancelled_at = clock_timestamp(), cancelled_by_user_id = $2 WHERE id = $1", [motionId, otherUserId]),
    ]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = results.find((result) => result.status === "rejected");
    assert.ok(rejected?.status === "rejected" && code("55000")(rejected.reason));
    const row = (await pool.query("SELECT cancel_reason, cancelled_at, cancelled_by_user_id FROM motions WHERE id = $1", [motionId])).rows[0];
    assert.ok(row.cancelled_at !== null);
    assert.ok(row.cancel_reason === "First" || row.cancel_reason === "Second");
    assert.equal(row.cancelled_by_user_id, row.cancel_reason === "First" ? userId : otherUserId);
    assert.deepEqual(await events(pool, motionId), history);
  });
});

test("legacy partial cancellation records stay unchanged and cannot be completed by another request", async () => {
  await withHistoricalDatabase(async ({ pool }) => {
    const items: Array<{ motionId: string; userId: string; before: unknown }> = [];
    for (let mask = 1; mask < 7; mask++) {
      const item = await seed(pool, mask % 2 === 0 ? "OPEN" : "PUBLISHED");
      await pool.query(`UPDATE motions SET
        cancel_reason = CASE WHEN ($2::integer & 1) <> 0 THEN 'Legacy request' END,
        cancelled_at = CASE WHEN ($2::integer & 2) <> 0 THEN clock_timestamp() END,
        cancelled_by_user_id = CASE WHEN ($2::integer & 4) <> 0 THEN $3::uuid END
        WHERE id = $1`, [item.motionId, mask, item.userId]);
      const before = (await pool.query("SELECT cancel_reason, cancelled_at::text, cancelled_by_user_id FROM motions WHERE id = $1", [item.motionId])).rows[0];
      items.push({ ...item, before });
    }
    await pool.query(await readFile(journalPath, "utf8"));
    await pool.query(await publicationCandidateSql());
    for (const item of items) {
      await assert.rejects(pool.query(`UPDATE motions SET
        cancel_reason = coalesce(cancel_reason, 'Another request'),
        cancelled_at = coalesce(cancelled_at, clock_timestamp()),
        cancelled_by_user_id = coalesce(cancelled_by_user_id, $2::uuid)
        WHERE id = $1`, [item.motionId, item.userId]), code("55000"));
      await pool.query("UPDATE motions SET cancel_reason = cancel_reason, cancelled_at = cancelled_at, cancelled_by_user_id = cancelled_by_user_id WHERE id = $1", [item.motionId]);
      await pool.query("UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = $1", [item.motionId]);
      const after = (await pool.query("SELECT cancel_reason, cancelled_at::text, cancelled_by_user_id FROM motions WHERE id = $1", [item.motionId])).rows[0];
      assert.deepEqual(after, item.before);
      assert.equal((await events(pool, item.motionId)).length, 1);
    }
  }, false);
});

test("a never-frozen motion can cancel locally with one admin-attributed transaction and cannot later freeze", async () => {
  await withDatabase(async ({ pool, database }) => {
    const { motionId, userId } = await seed(pool, "PUBLISHED");
    // Persistence acceptance for the future authorized request path, not a
    // claim that an HTTP cancellation handler/dispatcher is registered.
    await database.prisma.$transaction((tx) => withMotionStatusActor(tx, userId, async () => {
      await tx.$queryRaw`SELECT id FROM motions WHERE id = ${motionId}::uuid FOR UPDATE`;
      assert.equal(await tx.motionRosterSnapshot.count({ where: { motionId } }), 0);
      assert.equal(await tx.motionCommand.count({ where: { motionId, type: "OPEN" } }), 0);
      await tx.$executeRaw`UPDATE motions SET cancel_reason = 'Unfrozen cancellation', cancelled_at = clock_timestamp(), cancelled_by_user_id = ${userId}::uuid WHERE id = ${motionId}::uuid`;
      await tx.$executeRaw`UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = ${motionId}::uuid`;
    }));
    assert.deepEqual((await events(pool, motionId)).map((row) => [row.previous_status, row.new_status, row.actor_user_id]), [["DRAFT", "PUBLISHED", userId], ["PUBLISHED", "CANCELLED_BY_ADMIN", userId]]);
    await assert.rejects(createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId, frozenAt: new Date() }), InvalidFrozenRosterError);
    assert.equal(await database.prisma.motionRosterSnapshot.count({ where: { motionId } }), 0);
    assert.equal(await database.prisma.motionCommand.count({ where: { motionId } }), 0);
  });
});

test("historical journal-only schema: history cannot attach to a substituted draft during a parent-key wait", async () => {
  await withHistoricalDatabase(async ({ pool }) => {
    const { motionId, organizationId } = await seed(pool, "PUBLISHED");
    const blocker = await pool.connect();
    let inserting: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [motionId]);
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      inserting = pool.query("INSERT INTO motion_commands (id, motion_id, type, created_at) VALUES ($1, $2, 'seal', clock_timestamp())", [randomUUID(), motionId]).then(() => null, (error: unknown) => error);
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await pool.query("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]);
        if (result.rows[0].count > 0) { waiting = true; break; }
        await delay(10);
      }
      assert.ok(waiting);
      await blocker.query("UPDATE motions SET id = $2 WHERE id = $1", [motionId, randomUUID()]);
      await blocker.query("INSERT INTO motions (id, organization_id, status) VALUES ($1, $2, 'DRAFT')", [motionId, organizationId]);
      await blocker.query("COMMIT");
      const outcome = await inserting;
      assert.ok(code("23503")(outcome) || code("23514")(outcome));
      assert.equal((await pool.query("SELECT count(*)::integer AS count FROM motion_commands WHERE motion_id = $1", [motionId])).rows[0].count, 0);
      await pool.query("DELETE FROM motions WHERE id = $1", [motionId]);
    } finally {
      await blocker.query("ROLLBACK"); blocker.release();
      await inserting?.catch(() => {});
    }
  });
});

test("candidate journal schema: a published parent identity cannot be substituted while history waits", async () => {
  await withDatabase(async ({ pool }) => {
    const { motionId, history } = await seed(pool, "PUBLISHED");
    const blocker = await pool.connect();
    let inserting: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [motionId]);
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      inserting = pool.query("INSERT INTO motion_commands (id, motion_id, type, created_at) VALUES ($1, $2, 'seal', clock_timestamp())", [randomUUID(), motionId]);
      void inserting.catch(() => {});
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await pool.query("SELECT count(*)::integer count FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rows[0].count > 0) { waiting = true; break; }
        await delay(10);
      }
      assert.ok(waiting);
      await assert.rejects(blocker.query("UPDATE motions SET id = $2 WHERE id = $1", [motionId, randomUUID()]), code("55000"));
      await blocker.query("ROLLBACK");
      await inserting;
      assert.equal((await pool.query("SELECT count(*)::integer count FROM motion_commands WHERE motion_id = $1", [motionId])).rows[0].count, 1);
      assert.deepEqual(await events(pool, motionId), history);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await inserting?.catch(() => {}); blocker.release(); }
  });
});
