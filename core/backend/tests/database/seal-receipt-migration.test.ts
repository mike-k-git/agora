import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool, type PoolClient } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { createRecoveryRepository } from "../../src/modules/delivery/recovery-repository";
import { RecoveryRefusedError } from "../../src/modules/delivery/recovery";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { publishFixtureMotion } from "../helpers/publication-database";

const migration = "20261027100000_allow_seal_delivery_receipt";
const root = resolve(__dirname, "../../prisma/migrations"), receipt = "ab".repeat(32);
type CommandType = "open" | "seal" | "cancel";
interface Fixture {
  pool: Pool;
  database: DatabaseClient;
  sql: string;
  publish(): Promise<string>;
  command(motionId: string, type: CommandType, status?: "pending" | "delivered" | "blocked", hash?: string | null): Promise<string>;
}

// Storage/migration fixtures only, never a claimed provider or end-to-end result.
// Old schema is genuinely installed first; no disabled triggers or erased history.
async function fixture(run: (f: Fixture) => Promise<void>): Promise<void> {
  const source = process.env.TEST_DATABASE_URL;
  if (!source || !decodeURIComponent(new URL(source).pathname.slice(1)).endsWith("_test")) {
    throw new Error("SEAL receipt migration tests require an isolated TEST_DATABASE_URL ending in _test");
  }
  const url = new URL(source), adminUrl = new URL(source); adminUrl.pathname = "/postgres";
  const name = `seal_receipt_${randomUUID().replaceAll("-", "")}_test`; url.pathname = `/${name}`;
  const admin = new Pool({ connectionString: adminUrl.toString() });
  let pool: Pool | undefined, database: DatabaseClient | undefined, created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`); created = true;
    pool = new Pool({ connectionString: url.toString(), max: 6 });
    for (const entry of (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
      if (entry < migration) await pool.query(await readFile(resolve(root, entry, "migration.sql"), "utf8"));
    }
    database = createDatabaseClient(url.toString());
    const db = database, inspection = pool;
    const actor = randomUUID(), organizationId = randomUUID(), unitId = randomUUID();
    await db.prisma.user.create({ data: { id: actor, email: `${actor}@example.test` } });
    await db.prisma.organization.create({ data: { id: organizationId, name: "SEAL receipt migration" } });
    await db.prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await db.prisma.membership.create({ data: { id: randomUUID(), organizationId, unitId, userId: actor, type: "OWNER" } });
    await run({
      pool: inspection, database: db, sql: await readFile(resolve(root, migration, "migration.sql"), "utf8"),
      async publish() {
        const motionId = randomUUID();
        await publishFixtureMotion(db, { motionId, organizationId, actorUserId: actor });
        return motionId;
      },
      async command(motionId, type, status = "pending", hash = null) {
        if (type === "open") {
          await createMotionsRepository(db.prisma).freezeRosterAndEnqueueOpen({ motionId, frozenAt: new Date() });
          const open = await db.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } });
          await inspection.query(`UPDATE motion_commands SET status=$2::motion_command_status,
            completed_at=CASE WHEN $2::motion_command_status='pending' THEN NULL ELSE clock_timestamp() END,
            provider_tx_hash=$3 WHERE id=$1`, [open.id, status, hash]);
          return open.id;
        }
        const id = randomUUID();
        await inspection.query(`INSERT INTO motion_commands(id,motion_id,type,status,created_at,completed_at,provider_tx_hash)
          VALUES($1,$2,$3::motion_command_type,$4::motion_command_status,clock_timestamp(),
            CASE WHEN $4::motion_command_status='pending' THEN NULL ELSE clock_timestamp() END,$5)`,
        [id, motionId, type, status, hash]);
        return id;
      },
    });
  } finally {
    try { await database?.disconnect(); } finally {
      try { await pool?.end(); } finally {
        try { if (created) await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
      }
    }
  }
}

async function apply(f: Fixture, sql = f.sql): Promise<void> {
  const client = await f.pool.connect();
  try { await client.query(sql); }
  finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
}
async function constraint(pool: Pool) {
  return (await pool.query(`SELECT pg_get_constraintdef(oid) AS definition, convalidated AS validated
    FROM pg_constraint WHERE conrelid='motion_commands'::regclass AND conname='motion_commands_receipt_check'`)).rows;
}
async function guards(pool: Pool) {
  return (await pool.query(`SELECT t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) AS trigger,
      pg_get_functiondef(t.tgfoid) AS function FROM pg_trigger t
    WHERE NOT t.tgisinternal ORDER BY t.tgrelid::regclass::text,t.tgname`)).rows;
}
async function snapshot(pool: Pool) {
  const tables = (await pool.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
  const result: Record<string, unknown[]> = {};
  for (const { name } of tables) {
    result[name] = (await pool.query(`SELECT to_jsonb(t)::text AS row FROM public."${name.replaceAll('"', '""')}" t ORDER BY to_jsonb(t)::text`)).rows;
  }
  return result;
}
async function waiting(pool: Pool, waiter: number, blocker: number) {
  for (let i = 0; i < 200; i++) {
    if ((await pool.query("SELECT $2::integer = ANY(pg_blocking_pids($1::integer)) AS waiting", [waiter, blocker])).rows[0].waiting) return;
    await delay(5);
  }
  assert.fail("Expected native PostgreSQL blocking evidence");
}

test("SEAL receipt fresh upgrade validates the widened constraint without changing receipt/confirmation guards", async () => {
  await fixture(async (f) => {
    const before = await guards(f.pool);
    await apply(f);
    const check = await constraint(f.pool);
    assert.equal(check.length, 1); assert.equal(check[0].validated, true);
    assert.match(check[0].definition, /seal/u);
    assert.deepEqual(await guards(f.pool), before, "all installed trigger definitions/functions/enabled states remain unchanged");
    const motionId = await f.publish();
    const open = await f.command(motionId, "open", "delivered", receipt);
    const seal = await f.command(motionId, "seal", "delivered", receipt);
    assert.notEqual(open, seal);
    await assert.rejects(f.command(motionId, "cancel", "delivered", receipt), { code: "23514", constraint: "motion_commands_receipt_check" });
    await f.command(motionId, "cancel");
    await assert.rejects(f.command(motionId, "seal"), { code: "23505", constraint: "motion_commands_motion_id_type_key" });
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED",
      "storage permission alone does not finalize or change motion lifecycle");
  });
});

test("OPEN and SEAL receipts remain canonical, delivered-first and immutable across same-hash replay/requeue", async () => {
  await fixture(async (f) => {
    await apply(f);
    for (const type of ["open", "seal"] as const) {
      const id = await f.command(await f.publish(), type);
      await assert.rejects(f.pool.query("UPDATE motion_commands SET provider_tx_hash=$2 WHERE id=$1", [id, receipt]), { code: "23514" });
      for (const invalid of ["", "a".repeat(63), "a".repeat(65), "A".repeat(64), `${"a".repeat(63)}g`, `${"a".repeat(63)}\n`]) {
        await assert.rejects(f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [id, invalid]),
          { code: "23514", constraint: "motion_commands_receipt_check" });
      }
      await f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [id, receipt]);
      await f.pool.query("UPDATE motion_commands SET provider_tx_hash=$2 WHERE id=$1", [id, receipt]);
      for (const hash of [null, "cd".repeat(32)]) {
        await assert.rejects(f.pool.query("UPDATE motion_commands SET provider_tx_hash=$2 WHERE id=$1", [id, hash]), { code: "55000" });
      }
      await f.pool.query("UPDATE motion_commands SET status='blocked',last_error_code='http_500' WHERE id=$1", [id]);
      await f.pool.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE id=$1", [id]);
      assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id } })).providerTxHash, receipt);
      await assert.rejects(f.pool.query("UPDATE motion_commands SET provider_tx_hash=NULL WHERE id=$1", [id]), { code: "55000" });
    }
  });
});

test("SEAL receipt storage does not borrow OPEN-only confirmation fields or weaken their write-once guard", async () => {
  await fixture(async (f) => {
    await apply(f);
    const motionId = await f.publish();
    const seal = await f.command(motionId, "seal", "delivered", receipt);
    const open = await f.command(motionId, "open", "delivered", receipt);
    await assert.rejects(f.pool.query("UPDATE motion_commands SET first_confirmed_at=clock_timestamp(),first_confirmation_timely=true WHERE id=$1", [seal]),
      { code: "23514", constraint: "motion_commands_confirmation_check" });
    const stored = await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: seal } });
    assert.equal(stored.firstConfirmedAt, null); assert.equal(stored.firstConfirmationTimely, null);
    await f.pool.query("UPDATE motion_commands SET first_confirmed_at=clock_timestamp(),first_confirmation_timely=true WHERE id=$1", [open]);
    await assert.rejects(f.pool.query("UPDATE motion_commands SET first_confirmation_timely=false WHERE id=$1", [open]), { code: "55000" });
    await assert.rejects(f.pool.query("UPDATE motion_commands SET first_confirmed_at=NULL,first_confirmation_timely=NULL WHERE id=$1", [open]), { code: "55000" });
  });
});

test("populated receipt upgrade preserves all rows, legacy unknown confirmation, frozen evidence and leased attempts", async () => {
  await fixture(async (f) => {
    const repository = createMotionsRepository(f.database.prisma);
    const motions = [await f.publish(), await f.publish(), await f.publish()];
    for (const motionId of motions) await repository.freezeRosterAndEnqueueOpen({ motionId, frozenAt: new Date() });
    const commands = await f.database.prisma.motionCommand.findMany({ where: { type: "OPEN" }, orderBy: { motionId: "asc" } });
    const [known, legacy, pending] = motions.map((id) => commands.find((command) => command.motionId === id)!);
    await f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2,first_confirmed_at=clock_timestamp(),first_confirmation_timely=true WHERE id=$1", [known!.id, receipt]);
    await f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [legacy!.id, "cd".repeat(32)]);
    const seal = await f.command(motions[0]!, "seal", "blocked");
    await f.pool.query("UPDATE motion_commands SET last_error_code='seal_reconcile' WHERE id=$1", [seal]);
    await f.command(motions[0]!, "cancel");
    const delivery = createMotionDeliveryRepository(f.database.prisma), [claim] = await delivery.claimPending(1, 120);
    assert.ok(claim); assert.equal(claim.commandId, pending!.id); assert.equal(await delivery.beginDispatch(claim), true);
    await assert.rejects(f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [seal, receipt]),
      { code: "23514", constraint: "motion_commands_receipt_check" });
    const before = await snapshot(f.pool), beforeGuards = await guards(f.pool);
    await apply(f);
    assert.deepEqual(await snapshot(f.pool), before, "migration changes no existing row or history");
    assert.deepEqual(await guards(f.pool), beforeGuards);
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: legacy!.id } })).firstConfirmedAt, null);
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: seal } })).providerTxHash, null);
  });
});

test("SEAL receipt migration failure after ALTER rolls back the constraint and all evidence before retry", async () => {
  await fixture(async (f) => {
    const motionId = await f.publish(), seal = await f.command(motionId, "seal");
    const before = await constraint(f.pool), rows = await snapshot(f.pool), beforeGuards = await guards(f.pool);
    const fault = f.sql.replace(/^COMMIT;/mu, "SELECT 1/0;\nCOMMIT;");
    assert.notEqual(fault, f.sql);
    await assert.rejects(apply(f, fault), { code: "22012" });
    assert.deepEqual(await constraint(f.pool), before); assert.deepEqual(await snapshot(f.pool), rows);
    assert.deepEqual(await guards(f.pool), beforeGuards);
    await assert.rejects(f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [seal, receipt]),
      { code: "23514", constraint: "motion_commands_receipt_check" });
    await apply(f);
    await f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [seal, receipt]);
  });
});

test("SEAL receipt migration has bounded lock failure and leaves the old constraint intact for a clean retry", { timeout: 30_000 }, async () => {
  await fixture(async (f) => {
    const before = await constraint(f.pool), beforeGuards = await guards(f.pool), blocker = await f.pool.connect();
    try {
      await blocker.query("BEGIN; LOCK TABLE motion_commands IN ACCESS SHARE MODE");
      await assert.rejects(apply(f), { code: "55P03" });
      assert.deepEqual(await constraint(f.pool), before); assert.deepEqual(await guards(f.pool), beforeGuards);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    await apply(f);
    assert.equal((await constraint(f.pool))[0].validated, true);
  });
});

test("concurrent SEAL receipt writer cannot observe an uncommitted constraint replacement", { timeout: 30_000 }, async () => {
  await fixture(async (f) => {
    const motionId = await f.publish(), seal = await f.command(motionId, "seal");
    const blocker = await f.pool.connect(), migrator = await f.pool.connect(), writer = await f.pool.connect();
    let upgrading: Promise<unknown> | undefined, writing: Promise<unknown> | undefined;
    const pid = async (client: PoolClient) => (await client.query<{ pid: number }>("SELECT pg_backend_pid()::integer AS pid")).rows[0]!.pid;
    const blockerPid = await pid(blocker), migratorPid = await pid(migrator), writerPid = await pid(writer);
    const key = String(9_000_000_000 + migratorPid);
    try {
      await blocker.query("SELECT pg_advisory_lock($1::bigint)", [key]);
      // Test-only barrier after the actual ALTER; do not weaken a production guard.
      const paused = f.sql.replace(/^COMMIT;/mu, `SELECT pg_advisory_xact_lock(${key});\nCOMMIT;`);
      assert.notEqual(paused, f.sql);
      upgrading = migrator.query(paused); void upgrading.catch(() => {});
      await waiting(f.pool, migratorPid, blockerPid);
      writing = writer.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2 WHERE id=$1", [seal, receipt]);
      void writing.catch(() => {});
      await waiting(f.pool, writerPid, migratorPid);
      await blocker.query("SELECT pg_advisory_unlock($1::bigint)", [key]);
      await upgrading; await writing;
      assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: seal } })).providerTxHash, receipt);
    } finally {
      await blocker.query("SELECT pg_advisory_unlock($1::bigint)", [key]).catch(() => {});
      await upgrading?.catch(() => {}); await migrator.query("ROLLBACK").catch(() => {});
      await writing?.catch(() => {}); await writer.query("ROLLBACK").catch(() => {});
      blocker.release(); migrator.release(); writer.release();
    }
  });
});

test("receipt storage widening does not make SEAL claimable or recoverable through OPEN APIs", async () => {
  await fixture(async (f) => {
    await apply(f);
    const seal = await f.command(await f.publish(), "seal");
    assert.deepEqual(await createMotionDeliveryRepository(f.database.prisma).claimPending(10, 120), []);
    const recovery = createRecoveryRepository(f.database.prisma);
    await assert.rejects(recovery.inspect({ kind: "open", jobId: seal }), (error) => error instanceof RecoveryRefusedError && error.code === "unsupported_job");
    assert.equal(await f.database.prisma.deliveryAttempt.count({ where: { motionCommandId: seal } }), 0);
  });
});
