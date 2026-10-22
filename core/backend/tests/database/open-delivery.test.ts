import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { getPostgresErrorCode } from "../../src/database/errors";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createOpenDeliveryService } from "../../src/modules/motions/open-delivery";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import type { VmsOpenClient } from "../../src/modules/motions/vms-open-client";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl === undefined) throw new Error("TEST_DATABASE_URL is required");
const testDatabaseUrl = databaseUrl;
if (!decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1)).endsWith("_test")) throw new Error("Database tests require a database ending in _test");
const txHash = "ab".repeat(32);
interface Fixture { database: DatabaseClient; motionId: string; commandId: string; userId: string; unitId: string; organizationId: string }

async function withFixture(callback: (fixture: Fixture) => Promise<void>): Promise<void> {
  const database = createDatabaseClient(testDatabaseUrl);
  const userId = randomUUID(), organizationId = randomUUID(), unitId = randomUUID(), motionId = randomUUID();
  try {
    await database.prisma.user.create({ data: { id: userId, email: `open-${userId}@example.com` } });
    await database.prisma.organization.create({ data: { id: organizationId, name: "OPEN delivery" } });
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1A" } });
    await database.prisma.membership.create({ data: { id: randomUUID(), userId, organizationId, unitId, type: "OWNER", validFrom: null } });
    await database.prisma.motion.create({ data: { id: motionId, organizationId, status: "PUBLISHED", voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000", closesAt: new Date(Date.now() + 3_600_000) } });
    await createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId, frozenAt: new Date("2026-08-01T12:00:00.000Z") });
    const commandId = (await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } })).id;
    await callback({ database, motionId, commandId, userId, organizationId, unitId });
  } finally {
    const tables = ["motion_status_transitions", "motions", "delivery_attempts", "motion_commands", "motion_roster_authorizations", "motion_roster_units", "motion_roster_snapshots"];
    try {
      await database.prisma.$transaction(async (tx) => {
        for (const table of tables) await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_immutable`);
        await tx.motionStatusTransition.deleteMany({ where: { motionId } });
        await tx.deliveryAttempt.deleteMany({ where: { motionCommand: { motionId } } });
        await tx.motionCommand.deleteMany({ where: { motionId } });
        await tx.motionRosterAuthorization.deleteMany({ where: { rosterUnit: { motionId } } });
        await tx.motionRosterUnit.deleteMany({ where: { motionId } });
        await tx.motionRosterSnapshot.deleteMany({ where: { motionId } });
        await tx.motion.deleteMany({ where: { id: motionId } });
        await tx.membership.deleteMany({ where: { organizationId } });
        await tx.unit.deleteMany({ where: { id: unitId } });
        await tx.organization.deleteMany({ where: { id: organizationId } });
        await tx.user.deleteMany({ where: { id: userId } });
        for (const table of tables) await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_immutable`);
      });
    } finally { await database.disconnect(); }
  }
}

function worker(database: DatabaseClient, open: VmsOpenClient["open"]) {
  return createOpenDeliveryService({
    repository: createMotionDeliveryRepository(database.prisma),
    client: { requestTimeoutMs: 40_000, open }, enabled: true, random: () => 1,
    logger: { info: () => {}, error: () => {} },
  });
}
async function expire(database: DatabaseClient, commandId: string): Promise<void> {
  await database.prisma.$executeRaw`UPDATE motion_commands SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = ${commandId}::uuid`;
}

test("OPEN worker sends only the frozen roster without holding database/lifecycle locks and commits receipt plus OPEN", async () => {
  await withFixture(async ({ database, motionId, commandId, userId, unitId }) => {
    await database.prisma.membership.updateMany({ where: { userId }, data: { validTo: new Date("2026-08-02T12:00:00.000Z"), type: "TENANT" } });
    const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
    try {
      const summary = await worker(database, async (snapshot) => {
        assert.equal(snapshot.motionId, motionId);
        assert.equal(snapshot.units[0]!.unitId, unitId);
        assert.equal(snapshot.units[0]!.weight.toFixed(4), "1.0000");
        assert.deepEqual(snapshot.units[0]!.authorizations.map((authorization) => authorization.userId), [userId]);
        const probe = await pool.connect();
        try {
          await probe.query("BEGIN");
          await probe.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE NOWAIT", [motionId]);
          await probe.query("SELECT id FROM motion_commands WHERE id = $1 FOR UPDATE NOWAIT", [commandId]);
          await probe.query("SELECT id FROM users WHERE id = $1 FOR UPDATE NOWAIT", [userId]);
        } finally { await probe.query("ROLLBACK"); probe.release(); }
        return { kind: "success", txHash };
      }).runOnce();
      assert.equal(summary.delivered, 1);
      const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
      assert.equal(command.status, "DELIVERED"); assert.equal(command.providerTxHash, txHash);
      assert.equal(command.leaseToken, null); assert.ok(command.completedAt !== null);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "OPEN");
      const attempt = await database.prisma.deliveryAttempt.findFirstOrThrow({ where: { motionCommandId: commandId } });
      assert.equal(attempt.outcome, "delivered");
    } finally { await pool.end(); }
  });
});

test("insufficient funds after an older unresolved OPEN remains retryable and never cancels", async () => {
  await withFixture(async ({ database, commandId, motionId }) => {
    const repository = createMotionDeliveryRepository(database.prisma);
    const [old] = await repository.claimPending(1, 120);
    await repository.beginDispatch(old!); await expire(database, commandId);
    const summary = await worker(database, async () => ({ kind: "retry-or-cancel", errorCode: "anchor_insufficient_funds" })).runOnce();
    assert.equal(summary.pending, 1); assert.equal(summary.cancelled, 0);
    const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
    assert.equal(command.status, "PENDING"); assert.equal(command.providerTxHash, null);
    assert.equal(command.lastErrorCode, "anchor_insufficient_funds");
    assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
    assert.equal(await database.prisma.motionCommand.count({ where: { motionId, type: "CANCEL" } }), 0);
    const unresolved = await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: old!.leaseToken } });
    assert.equal(unresolved.state, "UNRESOLVED"); assert.equal(unresolved.observedAt, null);
    const insufficientFunds = await database.prisma.deliveryAttempt.findFirstOrThrow({
      where: { motionCommandId: commandId, id: { not: old!.leaseToken } },
    });
    assert.equal(insufficientFunds.state, "UNRESOLVED");
    assert.equal(insufficientFunds.errorCode, "anchor_insufficient_funds");
    assert.equal(insufficientFunds.outcome, "retry");
    assert.ok(insufficientFunds.observedAt !== null);
  });
});

test("durable cancellation intent arriving during OPEN I/O suppresses late promotion", async () => {
  await withFixture(async ({ database, commandId, motionId, userId }) => {
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const pass = worker(database, async () => { started.resolve(); await release.promise; return { kind: "success", txHash }; }).runOnce();
    await started.promise;
    await database.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM motions WHERE id = ${motionId}::uuid FOR UPDATE`;
      await tx.$executeRaw`
        UPDATE motions SET cancel_reason = 'Cancellation requested',
          cancelled_by_user_id = ${userId}::uuid, cancelled_at = clock_timestamp()
        WHERE id = ${motionId}::uuid
      `;
      await tx.motionCommand.create({ data: { id: randomUUID(), motionId, type: "CANCEL", createdAt: new Date() } });
    });
    release.resolve(); assert.equal((await pass).delivered, 1);
    const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
    assert.equal(command.status, "DELIVERED"); assert.equal(command.providerTxHash, txHash);
    const motion = await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    assert.equal(motion.status, "PUBLISHED"); assert.equal(motion.cancelReason, "Cancellation requested");
    assert.equal(motion.cancelledByUserId, userId);
    assert.ok(motion.cancelledAt !== null);
    const cancellation = await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "CANCEL" } });
    assert.equal(cancellation.status, "PENDING"); assert.equal(cancellation.attemptCount, 0);
  });
});

test("worker takeover rejects the late OPEN owner without changing receipt or motion state", async () => {
  await withFixture(async ({ database, commandId, motionId }) => {
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const oldPass = worker(database, async () => { started.resolve(); await release.promise; return { kind: "success", txHash }; }).runOnce();
    await started.promise; await expire(database, commandId);
    assert.equal((await worker(database, async () => ({ kind: "success", txHash })).runOnce()).delivered, 1);
    const before = await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    release.resolve(); const oldResult = await oldPass;
    assert.equal(oldResult.leaseLost, 1); assert.equal(oldResult.delivered, 0);
    const after = await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    assert.equal(after.status, "OPEN"); assert.equal(after.updatedAt?.getTime(), before.updatedAt?.getTime());
    assert.equal((await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } })).providerTxHash, txHash);
    assert.equal(await database.prisma.deliveryAttempt.count({ where: { motionCommandId: commandId, observedAt: { not: null } } }), 2);
  });
});

test("failed domain persistence rolls back OPEN receipt, delivery and attempt observation atomically", async () => {
  await withFixture(async ({ database, commandId, motionId }) => {
    const repository = createMotionDeliveryRepository(database.prisma);
    const [claim] = await repository.claimPending(1, 120); await repository.beginDispatch(claim!);
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION test_reject_open_transition() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status = 'OPEN' THEN RAISE EXCEPTION 'test OPEN failure' USING ERRCODE = '23514'; END IF; RETURN NEW; END $$`);
    await database.prisma.$executeRawUnsafe(`CREATE TRIGGER test_reject_open_transition BEFORE UPDATE ON motions FOR EACH ROW EXECUTE FUNCTION test_reject_open_transition()`);
    try {
      await assert.rejects(repository.applyResult(claim!, { kind: "success", txHash }, 1), (error) => getPostgresErrorCode(error) === "23514");
      const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
      assert.equal(command.status, "PENDING"); assert.equal(command.providerTxHash, null);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
      assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim!.leaseToken } })).observedAt, null);
    } finally {
      await database.prisma.$executeRawUnsafe("DROP TRIGGER test_reject_open_transition ON motions");
      await database.prisma.$executeRawUnsafe("DROP FUNCTION test_reject_open_transition()");
    }
    assert.equal((await repository.applyResult(claim!, { kind: "success", txHash }, 1)).applied, true);
  });
});

test("operator/conflict OPEN outcomes stop retries while cancellation outcomes reconcile Core", async () => {
  for (const kind of ["operator", "conflict", "cancelled"] as const) {
    await withFixture(async ({ database, commandId, motionId }) => {
      const summary = await worker(database, async () => ({ kind, errorCode: kind === "operator" ? "http_500" : kind === "conflict" ? "different_roster" : "motion_cancelled" })).runOnce();
      assert.equal(summary[kind === "cancelled" ? "cancelled" : "blocked"], 1);
      const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
      assert.equal(command.status, "BLOCKED"); assert.equal(command.providerTxHash, null);
      assert.deepEqual(await createMotionDeliveryRepository(database.prisma).claimPending(1, 120), []);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, kind === "cancelled" ? "CANCELLED_BY_ADMIN" : "PUBLISHED");
    });
  }
});

test("exact replay retains the receipt and a contradictory receipt is operator-blocked", async () => {
  await withFixture(async ({ database, commandId, motionId }) => {
    const repository = createMotionDeliveryRepository(database.prisma);
    assert.equal((await worker(database, async () => ({ kind: "success", txHash })).runOnce()).delivered, 1);
    const original = await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } });
    await assert.rejects(database.prisma.motionCommand.update({ where: { id: commandId }, data: { providerTxHash: "cd".repeat(32) } }), (error) => getPostgresErrorCode(error) === "55000");
    await repository.requeueTerminal(commandId);
    assert.equal((await worker(database, async () => ({ kind: "success", txHash })).runOnce()).delivered, 1);
    assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).updatedAt?.getTime(), original.updatedAt?.getTime());
    await repository.requeueTerminal(commandId);
    assert.equal((await worker(database, async () => ({ kind: "success", txHash: "cd".repeat(32) })).runOnce()).blocked, 1);
    const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
    assert.equal(command.status, "BLOCKED"); assert.equal(command.lastErrorCode, "open_receipt_conflict");
    assert.equal(command.providerTxHash, txHash);
  });
});

test("successful replay cannot reopen a newer closed motion", async () => {
  await withFixture(async ({ database, commandId, motionId }) => {
    assert.equal((await worker(database, async () => ({ kind: "success", txHash })).runOnce()).delivered, 1);
    await database.prisma.motion.update({ where: { id: motionId }, data: { status: "CLOSED_YES" } });
    await createMotionDeliveryRepository(database.prisma).requeueTerminal(commandId);
    assert.equal((await worker(database, async () => ({ kind: "success", txHash })).runOnce()).delivered, 1);
    assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "CLOSED_YES");
  });
});

test("OPEN completion rechecks expiry after waiting for the motion lock", async () => {
  await withFixture(async ({ database, commandId, motionId }) => {
    const repository = createMotionDeliveryRepository(database.prisma);
    const [claim] = await repository.claimPending(1, 120); await repository.beginDispatch(claim!);
    const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [motionId]);
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid()::integer AS pid")).rows[0]!.pid;
      const completing = repository.applyResult(claim!, { kind: "success", txHash }, 1);
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiters = await database.prisma.$queryRaw<Array<{ count: number }>>`SELECT count(*)::integer AS count FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
        if (waiters[0]!.count > 0) { blocked = true; break; }
        await delay(10);
      }
      assert.ok(blocked, "completion is waiting for the held domain lock");
      await blocker.query("UPDATE motion_commands SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [commandId]);
      await blocker.query("COMMIT");
      assert.equal((await completing).applied, false);
      assert.equal((await database.prisma.motion.findUniqueOrThrow({ where: { id: motionId } })).status, "PUBLISHED");
      const command = await database.prisma.motionCommand.findUniqueOrThrow({ where: { id: commandId } });
      assert.equal(command.status, "PENDING"); assert.equal(command.providerTxHash, null);
    } finally {
      await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); await pool.end();
    }
  });
});

test("dispatch requires actual remaining database-clock budget and first receipts require delivered state", async () => {
  await withFixture(async ({ database, commandId }) => {
    await assert.rejects(database.prisma.motionCommand.update({ where: { id: commandId }, data: { providerTxHash: txHash } }), (error) => getPostgresErrorCode(error) === "23514");
    const repository = createMotionDeliveryRepository(database.prisma);
    const [claim] = await repository.claimPending(1, 120);
    await database.prisma.$executeRaw`UPDATE motion_commands SET lease_expires_at = clock_timestamp() + interval '10 seconds' WHERE id = ${commandId}::uuid`;
    assert.equal(await repository.beginDispatch(claim!, 110), false);
    assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim!.leaseToken } })).state, "CLAIMED");
  });
});
