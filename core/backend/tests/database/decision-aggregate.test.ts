import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { Pool } from "pg";

import { getPostgresErrorCode } from "../../src/database/errors";
import { createDatabaseClient } from "../../src/database/prisma";
import { syntheticDecisionAggregate, syntheticDecisionAggregateData } from "../helpers/decision-aggregate";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

const migration = "20261029100000_add_motion_decision_aggregates";
const root = resolve(__dirname, "../../prisma/migrations");
const sql = () => readFile(resolve(root, migration, "migration.sql"), "utf8");
const code = (expected: string) => (error: unknown) => getPostgresErrorCode(error) === expected;
const mappings = [["passed", "CLOSED_YES"], ["failed", "CLOSED_NO"], ["no_quorum", "CANCELLED_NO_QUORUM"]] as const;

async function fixture(run: (f: { database: Awaited<ReturnType<typeof createPublicationTestDatabase>>; pool: Pool; motionId: string }) => Promise<void>, legacyStatus = "SEAL_IN_PROGRESS") {
  const motionId = randomUUID(), userId = randomUUID(), organizationId = randomUUID();
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: "synthetic" } });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic storage" } });
    await prisma.$executeRawUnsafe(`INSERT INTO motions(id,organization_id,created_by_user_id,status,passing_threshold,quorum_threshold)
      VALUES ($1::uuid,$2::uuid,$3::uuid,$4::motion_status,0.5,0.5)`, motionId, organizationId, userId, legacyStatus);
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try { await run({ database, pool, motionId }); }
  finally { try { await pool.end(); } finally { await database.disconnect(); } }
}

test("aggregate DB: primary/foreign keys and privacy-scoped columns match the storage contract", async () => {
  await fixture(async ({ pool }) => {
    const keys = (await pool.query(`SELECT conname,contype,pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid='motion_decision_aggregates'::regclass AND contype IN ('p','f','u') ORDER BY conname`)).rows;
    assert.deepEqual(keys.map((row) => row.conname), ["motion_decision_aggregates_motion_fkey", "motion_decision_aggregates_pkey",
      "motion_decision_aggregates_seal_command_key", "motion_decision_aggregates_seal_fkey", "motion_decision_aggregates_snapshot_fkey"]);
    assert.match(keys.find((row) => row.contype === "p")!.definition, /PRIMARY KEY \(motion_id\)/);
    for (const row of keys.filter((row) => row.contype === "f")) assert.doesNotMatch(row.definition, /CASCADE|SET NULL/);
    const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='motion_decision_aggregates' ORDER BY ordinal_position")).rows.map((row) => row.column_name);
    assert.deepEqual(columns, ["motion_id", "seal_command_id", "outcome", "tally_yes", "tally_no", "quorum_met", "sealed_root", "anchored_tx", "sealed_at",
      "decision_digest", "signature", "preimage_version", "roster_root", "passing_threshold", "quorum_basis", "quorum_threshold", "leaf_count",
      "chain_id", "contract_address", "writer_address", "block_tag", "block_number", "block_hash", "block_timestamp", "verified_at"]);
  });
});

for (const [outcome, status] of mappings) {
  test(`aggregate DB: ${outcome} permits only ${status}, aggregate before terminal journal`, async () => {
    await fixture(async ({ database, pool, motionId }) => {
      for (const [, target] of mappings) await assert.rejects(pool.query("UPDATE motions SET status=$2::motion_status WHERE id=$1", [motionId, target]), code("23514"));
      const before = await database.prisma.motionStatusTransition.count({ where: { motionId } });
      await database.prisma.$transaction(async (tx) => {
        await syntheticDecisionAggregate(tx, motionId, outcome);
        await tx.motion.update({ where: { id: motionId }, data: { status } });
      });
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId } }), before + 1);
      for (const [, target] of mappings) if (target !== status) await assert.rejects(pool.query("UPDATE motions SET status=$2::motion_status WHERE id=$1", [motionId, target]), code("23514"));
      await pool.query("UPDATE motions SET status=status WHERE id=$1", [motionId]);
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId } }), before + 1);
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId, type: "CANCEL" } }), 0);
    });
  });
}

test("aggregate DB: all columns reject mutation, including exact no-op UPDATE; DELETE is rejected", async () => {
  await fixture(async ({ database, pool, motionId }) => {
    const first = await database.prisma.$transaction((tx) => syntheticDecisionAggregate(tx, motionId));
    const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='motion_decision_aggregates'")).rows;
    for (const { column_name: column } of columns) {
      assert.match(column, /^[a-z_]+$/);
      await assert.rejects(pool.query(`UPDATE motion_decision_aggregates SET ${column}=${column} WHERE motion_id=$1`, [motionId]), code("55000"));
    }
    for (const assignment of ["sealed_at='2026-10-29T10:00:00.123456788Z'", "leaf_count=leaf_count+1", "anchored_tx=repeat('cd',32)", "outcome='failed'", "block_number='0x1'"]) {
      await assert.rejects(pool.query(`UPDATE motion_decision_aggregates SET ${assignment} WHERE motion_id=$1`, [motionId]), code("55000"));
    }
    await assert.rejects(pool.query("DELETE FROM motion_decision_aggregates WHERE motion_id=$1", [motionId]), code("55000"));
    assert.deepEqual(await database.prisma.motionDecisionAggregate.findUniqueOrThrow({ where: { motionId } }), first);
  });
});

test("aggregate DB: exact/conflicting duplicate INSERTs never overwrite the first signed or unsigned value", async () => {
  await fixture(async ({ database, pool, motionId }) => {
    const first = await database.prisma.$transaction((tx) => syntheticDecisionAggregate(tx, motionId));
    for (const change of [{}, { leafCount: 2n }, { sealedAt: "2026-10-29T10:00:00.123456788Z" }, { signature: "88".repeat(65) }]) {
      await assert.rejects(database.prisma.motionDecisionAggregate.create({ data: { ...first, ...change } }), code("23505"));
    }
    await assert.rejects(pool.query(`INSERT INTO motion_decision_aggregates SELECT * FROM motion_decision_aggregates WHERE motion_id=$1
      ON CONFLICT (motion_id) DO UPDATE SET sealed_at=EXCLUDED.sealed_at`, [motionId]), code("55000"));
    assert.deepEqual(await database.prisma.motionDecisionAggregate.findUniqueOrThrow({ where: { motionId } }), first);
    // INSERT failure is not a replay verdict: the future writer must compare all
    // wire fields and fail conflicts, never use DO NOTHING as "verified replay".
  });
});

test("aggregate DB: exact unsigned submicrosecond timestamp and full RPC quantities round-trip", async () => {
  await fixture(async ({ database, motionId }) => {
    await database.prisma.$transaction((tx) => syntheticDecisionAggregate(tx, motionId));
    const row = await database.prisma.motionDecisionAggregate.findUniqueOrThrow({ where: { motionId } });
    assert.equal(row.sealedAt, "2026-10-29T10:00:00.123456789Z");
    assert.equal(row.tallyYes, "1.0000"); assert.equal(row.leafCount, 1n);
    assert.equal(row.blockNumber, "0xffffffffffffffff");
    assert.equal(row.verifiedAt.toISOString(), "2026-10-29T10:01:00.123Z");
  });
});

test("aggregate DB: binding rejects wrong SEAL identity/receipt and frozen policy", async () => {
  await fixture(async ({ database, motionId }) => {
    const first = await database.prisma.$transaction((tx) => syntheticDecisionAggregateData(tx, motionId));
    const opening = await database.prisma.motionCommand.findUniqueOrThrow({ where: { motionId_type: { motionId, type: "OPEN" } } });
    for (const change of [{ sealCommandId: opening.id }, { sealCommandId: randomUUID() }, { motionId: randomUUID() },
      { anchoredTx: "99".repeat(32) }, { passingThreshold: "0.6000" }, { quorumThreshold: "0.0000" }]) {
      await assert.rejects(database.prisma.motionDecisionAggregate.create({ data: { ...first, ...change } }), code("23514"));
    }
    assert.equal(await database.prisma.motionDecisionAggregate.count(), 0);
    await database.prisma.motionDecisionAggregate.create({ data: first });
  });
});

test("aggregate DB: invalid wire/chain shape rejected before admission", async () => {
  await fixture(async ({ database, motionId }) => {
    const first = await database.prisma.$transaction((tx) => syntheticDecisionAggregateData(tx, motionId));
    for (const change of [{ tallyYes: "01.0000" }, { tallyNo: "1e4" }, { sealedAt: "not-a-time" }, { sealedRoot: "A".repeat(64) },
      { signature: "bad" }, { preimageVersion: 2 }, { leafCount: -1n }, { leafCount: 9007199254740992n },
      { outcome: "passed", quorumMet: false }, { outcome: "unknown" }, { chainId: 43113 }, { chainId: 1 },
      { blockNumber: "0x01" }, { blockTimestamp: "0x-1" }, { writerAddress: "0x" + "00".repeat(20) }, { blockHash: "bad" }]) {
      await assert.rejects(database.prisma.motionDecisionAggregate.create({ data: { ...first, ...change } }), code("23514"));
    }
    assert.equal(await database.prisma.motionDecisionAggregate.count(), 0);
    await database.prisma.motionDecisionAggregate.create({ data: first });
  });
});

test("aggregate DB: status/journal failure rolls back aggregate while retaining the acknowledged SEAL", async () => {
  await fixture(async ({ database, pool, motionId }) => {
    const data = await database.prisma.$transaction((tx) => syntheticDecisionAggregateData(tx, motionId));
    const sealBefore = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: data.sealCommandId } });
    const before = await database.prisma.motionStatusTransition.count({ where: { motionId } });
    await pool.query("ALTER TABLE motion_status_transitions ADD CONSTRAINT synthetic_reject_journal CHECK (false) NOT VALID");
    try {
      await assert.rejects(database.prisma.$transaction(async (tx) => {
        await tx.motionDecisionAggregate.create({ data });
        await tx.motion.update({ where: { id: motionId }, data: { status: "CLOSED_YES" } });
      }), code("23514"));
      assert.equal(await database.prisma.motionDecisionAggregate.count(), 0);
      assert.deepEqual(await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: data.sealCommandId } }), sealBefore);
      assert.equal(await database.prisma.motionCommand.count(), 2);
      assert.equal(await database.prisma.motionRosterSnapshot.count(), 1);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "SEAL_IN_PROGRESS");
      assert.equal(await database.prisma.motionStatusTransition.count({ where: { motionId } }), before);
    } finally { await pool.query("ALTER TABLE motion_status_transitions DROP CONSTRAINT synthetic_reject_journal"); }
  });
});

test("aggregate DB: competing inserts have one winner and retain the original evidence", async () => {
  await fixture(async ({ database, pool, motionId }) => {
    const original = await database.prisma.$transaction((tx) => syntheticDecisionAggregateData(tx, motionId));
    const results = await Promise.allSettled([1n, 2n].map((leafCount) => database.prisma.motionDecisionAggregate.create({ data: { ...original, leafCount } })));
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    const winner = results.find((result) => result.status === "fulfilled");
    assert.ok(winner?.status === "fulfilled");
    const loser = results.find((result) => result.status === "rejected");
    assert.ok(loser?.status === "rejected" && code("23505")(loser.reason));
    assert.equal((await pool.query("SELECT count(*)::int count FROM motion_decision_aggregates WHERE motion_id=$1", [motionId])).rows[0].count, 1);
    assert.deepEqual(await database.prisma.motionDecisionAggregate.findUniqueOrThrow({ where: { motionId } }), winner.value);
  });
});

for (const [, status] of mappings) {
  test(`aggregate upgrade: preserves legacy ${status} without fake backfill or no-op guard failure`, async () => {
    await fixture(async ({ database, pool, motionId }) => {
      assert.equal(await database.prisma.motionDecisionAggregate.count(), 0);
      await pool.query("UPDATE motions SET status=status,updated_at=clock_timestamp() WHERE id=$1", [motionId]);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, status);
      await pool.query("UPDATE motions SET status='SEAL_IN_PROGRESS' WHERE id=$1", [motionId]);
      await assert.rejects(pool.query("UPDATE motions SET status=$2::motion_status WHERE id=$1", [motionId, status]), code("23514"));
    }, status);
  });
}

test("aggregate migration: bounded lock failure and injected DDL failure leave no partial objects; fresh retry succeeds", async () => {
  const source = process.env.TEST_DATABASE_URL!;
  assert.ok(decodeURIComponent(new URL(source).pathname.slice(1)).endsWith("_test"));
  const url = new URL(source), adminUrl = new URL(source); adminUrl.pathname = "/postgres";
  const name = `agora_aggregate_${randomUUID().replaceAll("-", "")}_test`; url.pathname = `/${name}`;
  const admin = new Pool({ connectionString: adminUrl.toString() });
  await admin.query(`CREATE DATABASE "${name}"`);
  const pool = new Pool({ connectionString: url.toString() });
  const db = createDatabaseClient(url.toString());
  try {
    const legacyId = randomUUID(), userId = randomUUID(), organizationId = randomUUID();
    for (const entry of (await readdir(root)).sort()) {
      if (entry >= migration) continue;
      if (entry === "20261023100000_add_motion_publication") {
        await pool.query("INSERT INTO users(id,email,password_hash) VALUES ($1,$2,'synthetic')", [userId, `${userId}@example.test`]);
        await pool.query("INSERT INTO organizations(id,name) VALUES ($1,'Populated upgrade')", [organizationId]);
        await pool.query(`INSERT INTO motions(id,organization_id,created_by_user_id,status,passing_threshold,quorum_threshold)
          VALUES ($1,$2,$3,'CLOSED_YES',0.5,0.5)`, [legacyId, organizationId, userId]);
      }
      await pool.query(await readFile(resolve(root, entry, "migration.sql"), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOTDIR") return "";
        throw error;
      }));
    }
    await db.prisma.$transaction((tx) => syntheticDecisionAggregateData(tx, legacyId));
    const retained = () => pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM motions m) AS motions,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM motion_commands c) AS commands,
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY motion_id) FROM motion_roster_snapshots s) AS snapshots,
      (SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM motion_status_transitions j) AS journal`);
    const before = (await retained()).rows;
    const ddl = await sql();
    const blocker = await pool.connect(), runner = await pool.connect();
    const absent = async () => {
      assert.equal((await pool.query("SELECT to_regclass('motion_decision_aggregates') AS name")).rows[0].name, null);
      assert.equal((await pool.query("SELECT count(*)::int count FROM pg_proc WHERE proname IN ('protect_motion_decision_aggregate','bind_motion_decision_aggregate','require_motion_terminal_aggregate')")).rows[0].count, 0);
    };
    try {
      await blocker.query("BEGIN"); await blocker.query("LOCK TABLE motions IN ACCESS EXCLUSIVE MODE");
      await assert.rejects(runner.query(ddl), code("55P03"));
      await runner.query("ROLLBACK"); await blocker.query("ROLLBACK"); await absent();
      await assert.rejects(runner.query(ddl.replace("COMMIT;", "SELECT 1/0; COMMIT;")), code("22012"));
      await runner.query("ROLLBACK"); await absent();
      await runner.query(ddl);
      assert.equal(await db.prisma.motionDecisionAggregate.count(), 0);
      assert.deepEqual((await retained()).rows, before, "no rewritten legacy motion, SEAL receipt, snapshot or journal");
      assert.equal((await pool.query("SELECT count(*)::int count FROM pg_trigger WHERE tgname IN ('motion_decision_aggregates_immutable','motion_decision_aggregates_binding','motions_require_terminal_aggregate') AND tgenabled='O'")).rows[0].count, 3);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); runner.release(); }
  } finally {
    await db.disconnect(); await pool.end();
    try { await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
  }
});

test("aggregate DB: contract-valid leading-zero decimals round-trip without normalization",async()=>{
 await fixture(async({database,motionId})=>{
  const data=await database.prisma.$transaction(tx=>syntheticDecisionAggregateData(tx,motionId));
  const values={tallyYes:"0001.0000",tallyNo:"00.0000",passingThreshold:"000"+data.passingThreshold,quorumThreshold:"00"+data.quorumThreshold};
  await database.prisma.motionDecisionAggregate.create({data:{...data,...values}});
  const row=await database.prisma.motionDecisionAggregate.findUniqueOrThrow({where:{motionId}});
  for(const key of Object.keys(values) as (keyof typeof values)[]) assert.equal(row[key],values[key]);
 });
});
for(const passingThreshold of ["00.0000","01.0001","02.0000"]) test(`aggregate DB rejects invalid padded policy ${passingThreshold}`,async()=>{
 await fixture(async({database,motionId})=>{
  const data=await database.prisma.$transaction(tx=>syntheticDecisionAggregateData(tx,motionId));
  await assert.rejects(database.prisma.motionDecisionAggregate.create({data:{...data,passingThreshold}}),code("23514"));
 });
});
