import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { getPostgresErrorCode } from "../../src/database/errors";
import { Prisma } from "../../src/generated/prisma/client";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createFencedOutbox } from "../../src/modules/delivery/outbox";
import { createRecoveryRepository } from "../../src/modules/delivery/recovery-repository";
import { createRecoveryService, RecoveryRefusedError, type RecoveryRequest } from "../../src/modules/delivery/recovery";
import { runRecoveryCli } from "../../src/modules/delivery/recovery-cli";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";

const url = process.env.TEST_DATABASE_URL;
if (!url || !decodeURIComponent(new URL(url).pathname.slice(1)).endsWith("_test")) throw new Error("Recovery tests require TEST_DATABASE_URL ending in _test");
const databaseUrl = url;
const actor = { uid: 1000, gid: 1000 };
const initialTime = new Date("2026-08-01T12:00:00.000Z");
type Kind = "open" | "erasure";
interface Fixture { database: DatabaseClient; motionId: string; commandId: string; eventId: string }
async function fixture(callback: (input: Fixture) => Promise<void>, sameIds = false) {
  const database = createDatabaseClient(databaseUrl);
  const journalInstalled = (await database.prisma.$queryRaw<Array<{ journalInstalled: boolean }>>`
    SELECT to_regclass('motion_status_transitions') IS NOT NULL AS "journalInstalled"
  `)[0]?.journalInstalled === true;
  const userId = randomUUID(), organizationId = randomUUID(), unitId = randomUUID(), motionId = randomUUID();
  let eventId: string = randomUUID();
  try {
    await database.prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await database.prisma.organization.create({ data: { id: organizationId, name: "Recovery fixture" } });
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "R1" } });
    await database.prisma.membership.create({ data: { id: randomUUID(), userId, organizationId, unitId, type: "OWNER" } });
    await database.prisma.motion.create({ data: { id: motionId, organizationId, status: "PUBLISHED", voteType: "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000", closesAt: new Date(Date.now() + 3_600_000) } });
    await createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId, frozenAt: initialTime });
    const command = await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } });
    if (sameIds) eventId = command.id;
    await database.prisma.accountErasureEvent.create({ data: { id: eventId, type: "core.account-erased.v1", schemaVersion: 1, subjectId: userId, erasedAt: initialTime, delivery: { create: { status: "PENDING", nextAttemptAt: initialTime } } } });
    await callback({ database, motionId, commandId: command.id, eventId });
  } finally {
    // Only the isolated test fixture removes immutable history, atomically.
    const protectedTables = ["delivery_recovery_requests", "delivery_attempts", "motion_commands", "account_erasure_deliveries", "account_erasure_events", "motion_roster_authorizations", "motion_roster_units", "motion_roster_snapshots"];
    // #177 can land before this branch. Keep standalone and combined acceptance
    // compatible without weakening the journal or non-draft deletion guards.
    if (journalInstalled) protectedTables.push("motion_status_transitions", "motions");
    try {
      await database.prisma.$transaction(async (tx) => {
        for (const table of protectedTables) await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_immutable`);
        if (journalInstalled) await tx.$executeRaw`DELETE FROM motion_status_transitions WHERE motion_id = ${motionId}::uuid`;
        await tx.deliveryRecoveryRequest.deleteMany({ where: { OR: [{ motionCommand: { motionId } }, { erasureEventId: eventId }] } });
        await tx.deliveryAttempt.deleteMany({ where: { OR: [{ motionCommand: { motionId } }, { erasureEventId: eventId }] } });
        await tx.motionCommand.deleteMany({ where: { motionId } });
        await tx.accountErasureDelivery.deleteMany({ where: { eventId } });
        await tx.accountErasureEvent.deleteMany({ where: { id: eventId } });
        await tx.motionRosterAuthorization.deleteMany({ where: { rosterUnit: { motionId } } });
        await tx.motionRosterUnit.deleteMany({ where: { motionId } });
        await tx.motionRosterSnapshot.deleteMany({ where: { motionId } });
        await tx.motion.deleteMany({ where: { id: motionId } });
        await tx.membership.deleteMany({ where: { organizationId } });
        await tx.unit.deleteMany({ where: { organizationId } });
        await tx.organization.deleteMany({ where: { id: organizationId } });
        await tx.user.deleteMany({ where: { id: userId } });
        for (const table of protectedTables) await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_immutable`);
      });
    } finally { await database.disconnect(); }
  }
}
function outbox(input: Fixture, kind: Kind) { return createFencedOutbox(input.database.prisma, kind === "open" ? "motion" : "erasure"); }
function id(input: Fixture, kind: Kind) { return kind === "open" ? input.commandId : input.eventId; }
function request(input: Fixture, kind: Kind, changes: Partial<RecoveryRequest> = {}): RecoveryRequest {
  return { kind, jobId: id(input, kind), action: "requeue", requestId: randomUUID(), expectedStatus: "blocked", expectedAttemptCount: 1, reasonCode: "provider_recovered", ...changes };
}
async function finish(input: Fixture, kind: Kind, outcome: "blocked" | "delivered" | "duplicate" = "blocked") {
  const worker = outbox(input, kind);
  const [claim] = await worker.claimPending(1, 60);
  assert.ok(claim);
  assert.equal(await worker.beginDispatch(claim.jobId, claim.leaseToken), true);
  assert.equal(await worker.finish(claim.jobId, claim.leaseToken, outcome === "blocked" ? { kind: "blocked", errorCode: "http_500" } : { kind: outcome }), true);
  return claim;
}
const refused = (code: RecoveryRefusedError["code"]) => (error: unknown) => error instanceof RecoveryRefusedError && error.code === code;

for (const kind of ["open", "erasure"] as const) {
  test(`${kind} recovery atomically audits one requeue and preserves immutable content/history`, async () => {
    await fixture(async (input) => {
      const claim = await finish(input, kind);
      const repository = createRecoveryRepository(input.database.prisma);
      const service = createRecoveryService(repository);
      const before = await input.database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId: input.motionId }, include: { units: { include: { authorizations: true } } } });
      const event = await input.database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: input.eventId } });
      const attempt = await input.database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim.leaseToken } });
      const command = await input.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: input.commandId } });
      const operation = request(input, kind);
      const result = await service.recover(operation, actor);
      const audit = await input.database.prisma.deliveryRecoveryRequest.findUniqueOrThrow({ where: { id: operation.requestId } });
      assert.equal(result.alreadyApplied, false); assert.equal(audit.previousStatus, "blocked"); assert.equal(audit.previousAttemptCount, 1);
      assert.equal(audit.actorUid, actor.uid); assert.equal(audit.actorGid, actor.gid);
      assert.equal(audit.createdAt.getTime(), result.requeuedAt.getTime());
      const inspection = await repository.inspect({ kind, jobId: id(input, kind) });
      assert.equal(inspection.status, "pending"); assert.equal(inspection.attemptCount, 1); assert.equal(inspection.lastErrorCode, null);
      assert.equal(inspection.leasePresent, false); assert.equal(inspection.leaseExpiresAt, null);
      assert.deepEqual(await input.database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim.leaseToken } }), attempt);
      assert.deepEqual(await input.database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: input.eventId } }), event);
      assert.deepEqual(await input.database.prisma.motionRosterSnapshot.findUniqueOrThrow({ where: { motionId: input.motionId }, include: { units: { include: { authorizations: true } } } }), before);
      assert.equal((await input.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: input.commandId } })).providerTxHash, command.providerTxHash);
      await assert.rejects(input.database.prisma.deliveryRecoveryRequest.update({ where: { id: operation.requestId }, data: { reasonCode: "configuration_repaired" } }), (error) => getPostgresErrorCode(error) === "55000");
      await assert.rejects(input.database.prisma.deliveryRecoveryRequest.delete({ where: { id: operation.requestId } }), (error) => getPostgresErrorCode(error) === "55000");
    });
  });

  test(`${kind} recovery deduplicates concurrent request IDs and never requeues on retry`, async () => {
    await fixture(async (input) => {
      await finish(input, kind);
      const other = createDatabaseClient(databaseUrl);
      try {
        const operation = request(input, kind);
        const first = createRecoveryService(createRecoveryRepository(input.database.prisma));
        const second = createRecoveryService(createRecoveryRepository(other.prisma));
        const results = await Promise.all([first.recover(operation, actor), second.recover(operation, actor)]);
        assert.deepEqual(results.map((result) => result.alreadyApplied).sort(), [false, true]);
        assert.equal(results[0]!.requeuedAt.getTime(), results[1]!.requeuedAt.getTime());
        assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { id: operation.requestId } }), 1);
        const [claimed] = await outbox(input, kind).claimPending(1, 60);
        assert.ok(claimed);
        assert.equal((await first.recover(operation, actor)).alreadyApplied, true);
        const row = await createRecoveryRepository(input.database.prisma).inspect({ kind, jobId: id(input, kind) });
        assert.equal(row.leaseActive, true); assert.equal(row.attemptCount, 2);
        await assert.rejects(first.recover({ ...operation, requestId: randomUUID() }, actor), refused("state_changed"));
      } finally { await other.disconnect(); }
    });
  });

  test(`${kind} recovery refuses stale generations, unknown targets and conflicting request reuse`, async () => {
    await fixture(async (input) => {
      await finish(input, kind);
      const service = createRecoveryService(createRecoveryRepository(input.database.prisma));
      await assert.rejects(service.recover(request(input, kind, { expectedAttemptCount: 0 }), actor), refused("state_changed"));
      await assert.rejects(service.recover(request(input, kind, { jobId: randomUUID() }), actor), refused("not_found"));
      const operation = request(input, kind);
      await service.recover(operation, actor);
      await assert.rejects(service.recover({ ...operation, reasonCode: "configuration_repaired" }, actor), refused("request_conflict"));
      await assert.rejects(service.recover({ ...operation, expectedAttemptCount: 0 }, actor), refused("request_conflict"));
      await assert.rejects(service.recover({ ...operation, jobId: randomUUID() }, actor), refused("request_conflict"));
      await assert.rejects(service.recover(operation, { ...actor, uid: 1001 }), refused("request_conflict"));
      assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { OR: [{ motionCommandId: input.commandId }, { erasureEventId: input.eventId }] } }), 1);
    });
  });

  test(`${kind} recovery preserves older uncertainty and fences stale completions`, async () => {
    await fixture(async (input) => {
      const worker = outbox(input, kind);
      const [old] = await worker.claimPending(1, 60); assert.ok(old);
      await worker.beginDispatch(old.jobId, old.leaseToken);
      const table = Prisma.raw(kind === "open" ? "motion_commands" : "account_erasure_deliveries");
      const key = Prisma.raw(kind === "open" ? "id" : "event_id");
      await input.database.prisma.$executeRaw`UPDATE ${table} SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE ${key} = ${old.jobId}::uuid`;
      const current = await finish(input, kind);
      assert.equal(current.attemptCount, 2);
      const repository = createRecoveryRepository(input.database.prisma);
      const before = await input.database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: old.leaseToken } });
      assert.equal(before.state, "UNRESOLVED");
      await createRecoveryService(repository).recover(request(input, kind, { expectedAttemptCount: 2 }), actor);
      assert.deepEqual(await input.database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: old.leaseToken } }), before);
      assert.equal((await repository.inspect({ kind, jobId: old.jobId })).unresolvedAttemptCount, 1);
      assert.equal(await worker.finish(old.jobId, old.leaseToken, { kind: "delivered" }), false);
      assert.equal((await repository.inspect({ kind, jobId: old.jobId })).status, "pending");
      assert.equal((await input.database.prisma.motion.findUniqueOrThrow({ where: { id: input.motionId } })).status, "PUBLISHED");
    });
  });

  test(`${kind} recovery rolls back the transition when audit insertion fails`, async () => {
    await fixture(async (input) => {
      await finish(input, kind);
      const operation = request(input, kind), constraint = `reject_recovery_${randomUUID().replaceAll("-", "")}`;
      await input.database.prisma.$executeRawUnsafe(`ALTER TABLE delivery_recovery_requests ADD CONSTRAINT ${constraint} CHECK (id <> '${operation.requestId}'::uuid)`);
      try {
        await assert.rejects(createRecoveryService(createRecoveryRepository(input.database.prisma)).recover(operation, actor), (error) => getPostgresErrorCode(error) === "23514");
        const row = await createRecoveryRepository(input.database.prisma).inspect({ kind, jobId: id(input, kind) });
        assert.equal(row.status, "blocked"); assert.equal(row.lastErrorCode, "http_500");
        assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { id: operation.requestId } }), 0);
      } finally { await input.database.prisma.$executeRawUnsafe(`ALTER TABLE delivery_recovery_requests DROP CONSTRAINT ${constraint}`); }
    });
  });
}

test("delivered and historical duplicate erasure replay requires explicit action and keeps the original event", async () => {
  for (const status of ["delivered", "duplicate"] as const) await fixture(async (input) => {
    await finish(input, "erasure", status);
    const event = await input.database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: input.eventId } });
    const service = createRecoveryService(createRecoveryRepository(input.database.prisma));
    const operation = request(input, "erasure", { action: "replay-erasure", expectedStatus: status, reasonCode: "provider_restore" });
    await service.recover(operation, actor);
    assert.deepEqual(await input.database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: input.eventId } }), event);
    assert.equal((await outbox(input, "erasure").claimPending(1, 60))[0]?.jobId, input.eventId);
  });
});

test("distinct concurrent operator requests apply once and a shared request ID cannot name two targets", async () => {
  await fixture(async (input) => {
    await finish(input, "open"); await finish(input, "erasure");
    const other = createDatabaseClient(databaseUrl);
    try {
      const first = createRecoveryService(createRecoveryRepository(input.database.prisma));
      const second = createRecoveryService(createRecoveryRepository(other.prisma));
      const results = await Promise.allSettled([first.recover(request(input, "open"), actor), second.recover(request(input, "open"), actor)]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      const rejected = results.find((result) => result.status === "rejected");
      assert.ok(rejected?.status === "rejected" && refused("state_changed")(rejected.reason));
      assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { motionCommandId: input.commandId } }), 1);
      await finish(input, "open");
      const requestId = randomUUID();
      const targets = await Promise.allSettled([
        first.recover(request(input, "open", { requestId, expectedAttemptCount: 2 }), actor),
        second.recover(request(input, "erasure", { requestId }), actor),
      ]);
      assert.equal(targets.filter((result) => result.status === "fulfilled").length, 1);
      const conflict = targets.find((result) => result.status === "rejected");
      assert.ok(conflict?.status === "rejected" && refused("request_conflict")(conflict.reason));
      assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { id: requestId } }), 1);
    } finally { await other.disconnect(); }
  });
});

test("inspection sanitizes legacy errors and the CLI can recover through the real repository", async () => {
  await fixture(async (input) => {
    await finish(input, "erasure");
    const secret = "private subject secret@example.test postgresql://user:password@db/private";
    const repository = createRecoveryRepository(input.database.prisma);
    for (const lastErrorCode of [secret, "secret_account_name"]) {
      await input.database.prisma.accountErasureDelivery.update({ where: { eventId: input.eventId }, data: { lastErrorCode } });
      assert.equal((await repository.inspect({ kind: "erasure", jobId: input.eventId })).lastErrorCode, null);
    }
    const stdout: string[] = [], stderr: string[] = [];
    const operation = request(input, "erasure");
    const result = await runRecoveryCli(["requeue", "--kind", "erasure", "--id", input.eventId,
      "--request-id", operation.requestId, "--expected-status", "blocked", "--expected-attempt-count", "1", "--reason-code", "provider_recovered"], {
      connect: () => ({ repository, disconnect: async () => {} }), executionContext: () => actor,
      stdout: (value) => stdout.push(value), stderr: (value) => stderr.push(value),
    });
    assert.equal(result, 0); assert.equal(stderr.length, 0); assert.equal(JSON.parse(stdout[0]!).result.requestId, operation.requestId);
    assert.ok(!stdout.join("").includes(secret));
    assert.equal((await repository.inspect({ kind: "erasure", jobId: input.eventId })).status, "pending");
    // The database rejects audit rows that misrepresent an action/state or reason.
    await assert.rejects(input.database.prisma.deliveryRecoveryRequest.create({ data: {
      id: randomUUID(), erasureEventId: input.eventId, action: "requeue", reasonCode: "provider_restore",
      actorUid: 1000, actorGid: 1000, previousStatus: "blocked", previousAttemptCount: 1,
    } }), (error) => getPostgresErrorCode(error) === "23514");
  });
});

test("recovery refuses delivered OPEN and SEAL/CANCEL; pending leases remain untouched", async () => {
  await fixture(async (input) => {
    const repository = createRecoveryRepository(input.database.prisma), service = createRecoveryService(repository);
    const [pending] = await outbox(input, "open").claimPending(1, 60); assert.ok(pending);
    await assert.rejects(service.recover(request(input, "open"), actor), refused("state_changed"));
    assert.equal((await input.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: input.commandId } })).leaseToken, pending.leaseToken);
    await outbox(input, "open").beginDispatch(pending.jobId, pending.leaseToken);
    await outbox(input, "open").finish(pending.jobId, pending.leaseToken, { kind: "delivered" });
    await assert.rejects(service.recover(request(input, "open"), actor), refused("state_changed"));
    for (const type of ["SEAL", "CANCEL"] as const) {
      const command = await input.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId: input.motionId, type, status: "BLOCKED", createdAt: initialTime, completedAt: initialTime } });
      await assert.rejects(service.recover(request(input, "open", { jobId: command.id, expectedAttemptCount: 0 }), actor), refused("unsupported_job"));
    }
    assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { motionCommand: { motionId: input.motionId } } }), 0);
  });
});

test("OPEN recovery preserves a verified receipt and durable cancel intent across later completion", async () => {
  await fixture(async (input) => {
    const delivery = createMotionDeliveryRepository(input.database.prisma);
    const [first] = await delivery.claimPending(1, 60); assert.ok(first);
    await delivery.beginDispatch(first);
    const txHash = "a".repeat(64);
    await delivery.applyResult(first, { kind: "success", txHash }, 30);
    await delivery.requeueTerminal(first.commandId);
    await finish(input, "open");
    await input.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId: input.motionId, type: "CANCEL", createdAt: initialTime } });
    await input.database.prisma.motion.update({ where: { id: input.motionId }, data: { status: "PUBLISHED" } });
    await createRecoveryService(createRecoveryRepository(input.database.prisma)).recover(request(input, "open", { expectedAttemptCount: 2 }), actor);
    const [second] = await delivery.claimPending(1, 60); assert.ok(second);
    await delivery.beginDispatch(second);
    await delivery.applyResult(second, { kind: "success", txHash }, 30);
    assert.equal((await input.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: first.commandId } })).providerTxHash, txHash);
    assert.equal((await input.database.prisma.motion.findUniqueOrThrow({ where: { id: input.motionId } })).status, "PUBLISHED");
  });
});

test("recovery rechecks state after waiting for the job lock and has bounded waits", async () => {
  await fixture(async (input) => {
    await finish(input, "open");
    const pool = new Pool({ connectionString: databaseUrl, max: 1 }), blocker = await pool.connect();
    const service = createRecoveryService(createRecoveryRepository(input.database.prisma));
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motion_commands WHERE id = $1 FOR UPDATE", [input.commandId]);
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
      const operation = service.recover(request(input, "open"), actor).then(() => null, (error: unknown) => error);
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await input.database.prisma.$queryRaw<Array<{ count: number }>>`SELECT count(*)::integer AS count FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
        if (result[0]!.count) { waiting = true; break; }
        await delay(10);
      }
      assert.ok(waiting);
      await blocker.query("UPDATE motion_commands SET status = 'pending', completed_at = NULL WHERE id = $1", [input.commandId]);
      await blocker.query("COMMIT");
      assert.ok(refused("state_changed")(await operation));
      // A second blocked job wait is bounded by the existing Core server timeout.
      await finish(input, "open");
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM motion_commands WHERE id = $1 FOR UPDATE", [input.commandId]);
      await assert.rejects(service.recover(request(input, "open", { expectedAttemptCount: 2 }), actor), UserLifecycleTimeoutError);
      assert.equal(await input.database.prisma.deliveryRecoveryRequest.count({ where: { motionCommandId: input.commandId } }), 0);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); await pool.end(); }
  });
});

test("discovery lists only supported blocked jobs, sanitizes errors and preserves all state/history", async () => {
  await fixture(async (input) => {
    await finish(input, "open"); await finish(input, "erasure");
    for (const type of ["SEAL", "CANCEL"] as const) {
      await input.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId: input.motionId, type, status: "BLOCKED", createdAt: initialTime, completedAt: initialTime } });
    }
    const secret = "postgresql://user:password@db/private secret@example.test";
    await input.database.prisma.accountErasureDelivery.update({ where: { eventId: input.eventId }, data: { lastErrorCode: secret } });
    const beforeCommands = await input.database.prisma.motionCommand.findMany({ where: { motionId: input.motionId }, orderBy: { id: "asc" } });
    const beforeAttempts = await input.database.prisma.deliveryAttempt.findMany({ orderBy: { id: "asc" } });
    const beforeEvent = await input.database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: input.eventId } });
    const service = createRecoveryService(createRecoveryRepository(input.database.prisma));
    const page = await service.list({});
    assert.deepEqual(page.items.map((row) => [row.kind, row.jobId, row.status, row.attemptCount, row.lastErrorCode]), [
      ["erasure", input.eventId, "blocked", 1, null], ["open", input.commandId, "blocked", 1, "http_500"],
    ]);
    assert.equal(page.nextCursor, null);
    for (const row of page.items) {
      assert.deepEqual(Object.keys(row).sort(), ["attemptCount", "jobId", "kind", "lastErrorCode", "status"]);
      const inspected = await service.inspect({ kind: row.kind, jobId: row.jobId });
      assert.equal(row.lastErrorCode, inspected.lastErrorCode);
      assert.equal(row.attemptCount, inspected.attemptCount);
    }
    assert.ok(!JSON.stringify(page).includes(secret));
    assert.ok(!JSON.stringify(page).includes(beforeEvent.subjectId));
    assert.deepEqual(await input.database.prisma.motionCommand.findMany({ where: { motionId: input.motionId }, orderBy: { id: "asc" } }), beforeCommands);
    assert.deepEqual(await input.database.prisma.deliveryAttempt.findMany({ orderBy: { id: "asc" } }), beforeAttempts);
    assert.deepEqual(await input.database.prisma.accountErasureEvent.findUniqueOrThrow({ where: { id: input.eventId } }), beforeEvent);
    assert.equal(await input.database.prisma.deliveryRecoveryRequest.count(), 0);
  });
});

test("discovery keyset pagination handles equal UUIDs across kinds and explicit kind filters", async () => {
  await fixture(async (input) => {
    await finish(input, "open"); await finish(input, "erasure");
    assert.equal(input.commandId, input.eventId);
    const service = createRecoveryService(createRecoveryRepository(input.database.prisma));
    const first = await service.list({ limit: 1 });
    assert.equal(first.items.length, 1); assert.equal(first.items[0]!.kind, "erasure");
    assert.deepEqual(first.nextCursor, { kind: "erasure", jobId: input.eventId });
    const second = await service.list({ limit: 1, after: first.nextCursor });
    assert.equal(second.items.length, 1); assert.equal(second.items[0]!.kind, "open");
    assert.equal(second.nextCursor, null);
    assert.deepEqual(await service.list({ after: { kind: "open", jobId: input.commandId } }), { items: [], nextCursor: null });
    assert.deepEqual((await service.list({ kind: "open" })).items.map((row) => row.kind), ["open"]);
    assert.deepEqual((await service.list({ kind: "erasure" })).items.map((row) => row.kind), ["erasure"]);
  }, true);
});

test("discovery continues by UUID within a kind and across a full-page kind boundary", async () => {
  await fixture(async (first) => {
    await finish(first, "open"); await finish(first, "erasure");
    await fixture(async (second) => {
      await finish(second, "open"); await finish(second, "erasure");
      const service = createRecoveryService(createRecoveryRepository(first.database.prisma));
      const erasureIds = [first.eventId, second.eventId].sort();
      const openIds = [first.commandId, second.commandId].sort();
      const one = await service.list({ kind: "erasure", limit: 1 });
      assert.equal(one.items[0]!.jobId, erasureIds[0]);
      const two = await service.list({ kind: "erasure", limit: 1, after: one.nextCursor });
      assert.equal(two.items[0]!.jobId, erasureIds[1]); assert.equal(two.nextCursor, null);
      const firstPage = await service.list({ limit: 2 });
      assert.deepEqual(firstPage.items.map((row) => row.jobId), erasureIds);
      assert.deepEqual(firstPage.nextCursor, { kind: "erasure", jobId: erasureIds[1] });
      const lastPage = await service.list({ limit: 2, after: firstPage.nextCursor });
      assert.deepEqual(lastPage.items.map((row) => row.jobId), openIds);
      assert.equal(lastPage.nextCursor, null);
    });
  });
});

test("discovery explicitly lists replay-eligible erasures while excluding delivered OPENs and pending jobs", async () => {
  for (const status of ["delivered", "duplicate"] as const) {
    await fixture(async (input) => {
      const service = createRecoveryService(createRecoveryRepository(input.database.prisma));
      assert.deepEqual(await service.list({}), { items: [], nextCursor: null });
      await finish(input, "open", "delivered"); await finish(input, "erasure", status);
      assert.deepEqual(await service.list({}), { items: [], nextCursor: null });
      const page = await service.list({ kind: "erasure", status });
      assert.deepEqual(page.items.map((row) => [row.kind, row.jobId, row.status]), [["erasure", input.eventId, status]]);
      assert.equal(page.nextCursor, null);
      assert.equal(await input.database.prisma.deliveryRecoveryRequest.count(), 0);
    });
  }
});

test("discovery reads committed state without waiting for a held job lock and the real CLI returns only metadata", async () => {
  await fixture(async (input) => {
    await finish(input, "erasure");
    const pool = new Pool({ connectionString: databaseUrl, max: 1 }), blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("UPDATE account_erasure_deliveries SET status = 'pending' WHERE event_id = $1", [input.eventId]);
      const stdout: string[] = [], stderr: string[] = [];
      const result = await runRecoveryCli(["list", "--kind", "erasure", "--limit", "1"], {
        connect: () => ({ repository: createRecoveryRepository(input.database.prisma), disconnect: async () => {} }),
        executionContext: () => { throw new Error("listing must not request identity"); },
        stdout: (value) => stdout.push(value), stderr: (value) => stderr.push(value),
      });
      assert.equal(result, 0); assert.equal(stderr.length, 0);
      const page = JSON.parse(stdout[0]!).result;
      assert.equal(page.items[0].status, "blocked"); assert.equal(page.items[0].jobId, input.eventId);
      assert.ok(!/payload|subject|leaseToken|actor|uid|gid/.test(stdout.join("")));
      assert.equal(await input.database.prisma.deliveryRecoveryRequest.count(), 0);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); await pool.end(); }
  });
});
