import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { getPostgresErrorCode } from "../../src/database/errors";
import { Prisma } from "../../src/generated/prisma/client";
import { createFencedOutbox } from "../../src/modules/delivery/outbox";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createAccountErasureDeliveryRepository } from "../../src/modules/auth/erasure-delivery-repository";
import { createErasureDeliveryService } from "../../src/modules/auth/erasure-delivery";
import { createVmsErasureClient } from "../../src/modules/auth/vms-erasure-client";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl === undefined) throw new Error("TEST_DATABASE_URL is required");
const testDatabaseUrl = databaseUrl;
if (!decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1)).endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

type Kind = "motion" | "erasure";
interface Item { userId: string; unitId: string; motionId: string; commandId: string; eventId: string }
interface Fixture { database: DatabaseClient; organizationId: string; items: Item[] }
const initialTime = new Date("2026-08-01T12:00:00.000Z");

function erasureWorker(database: DatabaseClient, transport: typeof fetch) {
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
  return createErasureDeliveryService({
    repository: createAccountErasureDeliveryRepository(database.prisma),
    client: createVmsErasureClient({
      baseUrl: "http://vms:8000", issuer: "core", requestTimeoutMs: 15_000,
      privateKeyBase64: Buffer.from(key.export({ format: "pem", type: "pkcs8" })).toString("base64"),
      fetch: transport,
    }),
    logger: { info: () => {}, error: () => {} }, intervalSeconds: 30,
    batchSize: 10, leaseSeconds: 120, maxBackoffSeconds: 3_600, enabled: true,
  });
}

test("erasure consumer blocks conflicts per event while later events deliver", async () => {
  await withFixture(async ({ database, items }) => {
    let sent = 0;
    const summary = await erasureWorker(database, async () => ++sent === 1
      ? Response.json({ detail: "subject_already_erased" }, { status: 409 })
      : new Response(null, { status: 204 })).runOnce();
    assert.equal(summary.blocked, 1);
    assert.equal(summary.delivered, 1);
    assert.equal(summary.duplicates, 0);
    assert.equal(summary.statusCounts.duplicate, 0);
    const rows = await database.prisma.accountErasureDelivery.findMany({ where: { eventId: { in: items.map((item) => item.eventId) } } });
    assert.deepEqual(rows.map((row) => row.status).sort(), ["BLOCKED", "DELIVERED"]);
    const blocked = rows.find((row) => row.status === "BLOCKED")!;
    assert.equal(blocked.lastErrorCode, "http_409");
    assert.equal(blocked.leaseToken, null);
  }, 2);
});

test("historical duplicate erasure state remains untouched until immutable exact replay", async () => {
  await withFixture(async ({ database, items }) => {
    const item = items[0]!;
    const repository = createAccountErasureDeliveryRepository(database.prisma);
    const [legacy] = await repository.claimPending(1, 120);
    assert.equal(await repository.beginDispatch(legacy!), true);
    assert.equal(await repository.markDuplicate(legacy!), true);
    const sent: Array<{ url: string; body: string }> = [];
    const service = erasureWorker(database, async (url, init) => {
      sent.push({ url: String(url), body: String(init?.body) });
      return new Response(null, { status: 204 });
    });
    assert.equal((await service.runOnce()).claimed, 0);
    assert.equal((await database.prisma.accountErasureDelivery.findUniqueOrThrow({ where: { eventId: item.eventId } })).status, "DUPLICATE");
    assert.equal(await service.requeueTerminal(item.eventId), true);
    assert.equal((await service.runOnce()).delivered, 1);
    assert.deepEqual(sent, [{
      url: `http://vms:8000/internal/v1/account-erasures/${item.eventId}`,
      body: JSON.stringify({ type: "core.account-erased.v1", schemaVersion: 1, subjectId: item.userId, erasedAt: initialTime.toISOString() }),
    }]);
    assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: legacy!.leaseToken } })).outcome, "duplicate");
  });
});

test("erasure dispatch rejects a claim with insufficient database-clock completion budget", async () => {
  await withFixture(async ({ database, items }) => {
    const repository = createAccountErasureDeliveryRepository(database.prisma);
    const [claim] = await repository.claimPending(1, 120);
    await database.prisma.$executeRaw`
      UPDATE account_erasure_deliveries SET lease_expires_at = clock_timestamp() + interval '10 seconds'
      WHERE event_id = ${items[0]!.eventId}::uuid
    `;
    assert.equal(await repository.beginDispatch(claim!, 85), false);
    assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim!.leaseToken } })).state, "CLAIMED");
  });
});

async function withFixture(callback: (fixture: Fixture) => Promise<void>, count = 1): Promise<void> {
  const database = createDatabaseClient(testDatabaseUrl);
  const organizationId = randomUUID();
  const items = Array.from({ length: count }, () => ({
    userId: randomUUID(), unitId: randomUUID(), motionId: randomUUID(),
    commandId: "", eventId: randomUUID(),
  }));
  try {
    await database.prisma.organization.create({ data: { id: organizationId, name: "Outbox fencing" } });
    for (const [index, item] of items.entries()) {
      await database.prisma.user.create({ data: { id: item.userId, email: `fencing-${item.userId}@example.com` } });
      await database.prisma.unit.create({ data: { id: item.unitId, organizationId, number: `${index + 1}` } });
      await database.prisma.membership.create({ data: {
        id: randomUUID(), userId: item.userId, unitId: item.unitId, organizationId,
        type: "OWNER", validFrom: null,
      } });
      await database.prisma.accountErasureEvent.create({ data: {
        id: item.eventId, type: "core.account-erased.v1", schemaVersion: 1,
        subjectId: item.userId, erasedAt: initialTime,
        delivery: { create: { status: "PENDING", nextAttemptAt: initialTime } },
      } });
    }
    for (const item of items) {
      await database.prisma.motion.create({ data: {
        id: item.motionId, organizationId, status: "PUBLISHED", voteType: "OWNER_VOTING",
        passingThreshold: "0.5000", quorumThreshold: "0.5000",
      } });
      await createMotionsRepository(database.prisma).freezeRosterAndEnqueueOpen({ motionId: item.motionId, frozenAt: initialTime });
      item.commandId = (await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId: item.motionId, type: "OPEN" } })).id;
    }
    await callback({ database, organizationId, items });
  } finally {
    // Test-only history removal is atomic, so a failed cleanup restores triggers.
    const protectedTables = [
      "motion_status_transitions", "motions",
      "delivery_attempts", "motion_commands", "account_erasure_deliveries",
      "account_erasure_events", "motion_roster_authorizations", "motion_roster_units",
      "motion_roster_snapshots",
    ];
    const motionIds = items.map((item) => item.motionId);
    const eventIds = items.map((item) => item.eventId);
    await database.prisma.$transaction(async (tx) => {
      for (const table of protectedTables) await tx.$executeRawUnsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_immutable`);
      await tx.motionStatusTransition.deleteMany({ where: { motionId: { in: motionIds } } });
      await tx.deliveryAttempt.deleteMany({ where: { OR: [{ motionCommand: { motionId: { in: motionIds } } }, { erasureEventId: { in: eventIds } }] } });
      await tx.motionCommand.deleteMany({ where: { motionId: { in: motionIds } } });
      await tx.accountErasureDelivery.deleteMany({ where: { eventId: { in: eventIds } } });
      await tx.accountErasureEvent.deleteMany({ where: { id: { in: eventIds } } });
      await tx.motionRosterAuthorization.deleteMany({ where: { rosterUnit: { motionId: { in: motionIds } } } });
      await tx.motionRosterUnit.deleteMany({ where: { motionId: { in: motionIds } } });
      await tx.motionRosterSnapshot.deleteMany({ where: { motionId: { in: motionIds } } });
      await tx.motion.deleteMany({ where: { id: { in: motionIds } } });
      await tx.membership.deleteMany({ where: { organizationId } });
      await tx.unit.deleteMany({ where: { organizationId } });
      await tx.organization.deleteMany({ where: { id: organizationId } });
      await tx.user.deleteMany({ where: { id: { in: items.map((item) => item.userId) } } });
      for (const table of protectedTables) await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE TRIGGER ${table}_immutable`);
    });
    await database.disconnect();
  }
}

function jobId(item: Item, kind: Kind): string { return kind === "motion" ? item.commandId : item.eventId; }
function identifiers(kind: Kind) {
  return {
    table: Prisma.raw(kind === "motion" ? "motion_commands" : "account_erasure_deliveries"),
    key: Prisma.raw(kind === "motion" ? "id" : "event_id"),
  };
}
async function expire(database: DatabaseClient, kind: Kind, id: string): Promise<void> {
  const { table, key } = identifiers(kind);
  await database.prisma.$executeRaw`UPDATE ${table} SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE ${key} = ${id}::uuid`;
}
async function row(database: DatabaseClient, kind: Kind, id: string) {
  const { table, key } = identifiers(kind);
  const rows = await database.prisma.$queryRaw<Array<{ status: string; leaseToken: string | null; attemptCount: number; nextAttemptAt: Date; leaseExpiresAt: Date | null }>>`
    SELECT status::text AS status, lease_token AS "leaseToken", attempt_count AS "attemptCount",
           next_attempt_at AS "nextAttemptAt", lease_expires_at AS "leaseExpiresAt"
    FROM ${table} WHERE ${key} = ${id}::uuid
  `;
  return rows[0]!;
}

for (const kind of ["motion", "erasure"] as const) {
  test(`${kind}: concurrent claimers produce one durable attempt and one owner`, async () => {
    await withFixture(async ({ database, items }) => {
      const other = createDatabaseClient(testDatabaseUrl);
      try {
        const batches = await Promise.all([
          createFencedOutbox(database.prisma, kind).claimPending(1, 60),
          createFencedOutbox(other.prisma, kind).claimPending(1, 60),
        ]);
        assert.deepEqual(batches.map((batch) => batch.length).sort(), [0, 1]);
        const claim = batches.flat()[0]!;
        assert.equal(claim.jobId, jobId(items[0]!, kind));
        assert.equal(claim.attemptCount, 1);
        const parent = await row(database, kind, claim.jobId);
        assert.equal(parent.leaseToken, claim.leaseToken);
        assert.equal(parent.nextAttemptAt.getTime(), initialTime.getTime());
        assert.equal(parent.leaseExpiresAt?.getTime(), claim.leaseExpiresAt.getTime());
        const attempt = await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: claim.leaseToken } });
        assert.equal(attempt.state, "CLAIMED");
        assert.equal(attempt.dispatchStartedAt, null);
        assert.equal(attempt.legacy, false);
      } finally { await other.disconnect(); }
    });
  });

  test(`${kind}: a busy first row is skipped without blocking a later job`, async () => {
    await withFixture(async ({ database, items }) => {
      const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
      const blocker = await pool.connect();
      const { table, key } = identifiers(kind);
      const ids = items.map((item) => jobId(item, kind)).sort();
      try {
        await blocker.query("BEGIN");
        await blocker.query(`SELECT ${kind === "motion" ? "id" : "event_id"} FROM ${kind === "motion" ? "motion_commands" : "account_erasure_deliveries"} WHERE ${kind === "motion" ? "id" : "event_id"} = $1 FOR UPDATE`, [ids[0]]);
        const claimed = await createFencedOutbox(database.prisma, kind).claimPending(1, 60);
        assert.equal(claimed[0]?.jobId, ids[1]);
        const untouched = await database.prisma.$queryRaw<Array<{ count: number }>>`SELECT attempt_count AS count FROM ${table} WHERE ${key} = ${ids[0]}::uuid`;
        assert.equal(untouched[0]?.count, 0);
      } finally {
        await blocker.query("ROLLBACK"); blocker.release(); await pool.end();
      }
    }, 2);
  });

  test(`${kind}: takeover before dispatch rejects the old sender and preserves claimed history`, async () => {
    await withFixture(async ({ database }) => {
      const outbox = createFencedOutbox(database.prisma, kind);
      const [first] = await outbox.claimPending(1, 60);
      await expire(database, kind, first!.jobId);
      const [second] = await outbox.claimPending(1, 60);
      assert.notEqual(first!.leaseToken, second!.leaseToken);
      assert.equal(await outbox.beginDispatch(first!.jobId, first!.leaseToken), false);
      assert.equal(await outbox.beginDispatch(second!.jobId, second!.leaseToken), true);
      assert.equal(await outbox.beginDispatch(second!.jobId, second!.leaseToken), false);
      assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: first!.leaseToken } })).state, "CLAIMED");
    });
  });

  test(`${kind}: a late retry cannot resurrect a newer delivered job`, async () => {
    await withFixture(async ({ database }) => {
      const outbox = createFencedOutbox(database.prisma, kind);
      const [first] = await outbox.claimPending(1, 60);
      assert.equal(await outbox.beginDispatch(first!.jobId, first!.leaseToken), true);
      await expire(database, kind, first!.jobId);
      const [second] = await outbox.claimPending(1, 60);
      assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: first!.leaseToken } })).state, "UNRESOLVED");
      assert.equal(await outbox.beginDispatch(second!.jobId, second!.leaseToken), true);
      assert.equal(await outbox.finish(second!.jobId, second!.leaseToken, { kind: "delivered" }), true);
      assert.equal(await outbox.finish(first!.jobId, first!.leaseToken, { kind: "retry", errorCode: "transport_failure" }, 30), false);
      assert.equal(await outbox.heartbeat(first!.jobId, first!.leaseToken, 60), false);
      assert.equal((await row(database, kind, first!.jobId)).status, "delivered");
      const late = await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: first!.leaseToken } });
      assert.equal(late.state, "UNRESOLVED"); assert.equal(late.outcome, "retry");
      assert.ok(late.observedAt !== null);
    });
  });

  test(`${kind}: a late success cannot overwrite a newer retry schedule`, async () => {
    await withFixture(async ({ database }) => {
      const outbox = createFencedOutbox(database.prisma, kind);
      const [first] = await outbox.claimPending(1, 60);
      await outbox.beginDispatch(first!.jobId, first!.leaseToken);
      await expire(database, kind, first!.jobId);
      const [second] = await outbox.claimPending(1, 60);
      await outbox.beginDispatch(second!.jobId, second!.leaseToken);
      assert.equal(await outbox.finish(second!.jobId, second!.leaseToken, { kind: "retry", errorCode: "lock_unavailable" }, 30), true);
      const scheduled = await row(database, kind, first!.jobId);
      assert.equal(await outbox.finish(first!.jobId, first!.leaseToken, { kind: "delivered" }), false);
      const preserved = await row(database, kind, first!.jobId);
      assert.equal(preserved.status, "pending");
      assert.equal(preserved.nextAttemptAt.getTime(), scheduled.nextAttemptAt.getTime());
      assert.equal(preserved.leaseToken, null);
      assert.deepEqual(await outbox.claimPending(1, 60), []);
      assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: first!.leaseToken } })).outcome, "delivered");
    });
  });

  test(`${kind}: terminal operator replay fences old callbacks and retains immutable evidence`, async () => {
    await withFixture(async ({ database }) => {
      const outbox = createFencedOutbox(database.prisma, kind);
      const [first] = await outbox.claimPending(1, 60);
      await outbox.beginDispatch(first!.jobId, first!.leaseToken);
      assert.equal(await outbox.finish(first!.jobId, first!.leaseToken, { kind: "blocked", errorCode: "http_500" }), true);
      assert.equal(await outbox.requeueTerminal(first!.jobId), true);
      assert.equal(await outbox.requeueTerminal(first!.jobId), false);
      const [second] = await outbox.claimPending(1, 60);
      assert.notEqual(first!.leaseToken, second!.leaseToken);
      assert.equal(await outbox.finish(first!.jobId, first!.leaseToken, { kind: "delivered" }), false);
      assert.equal((await row(database, kind, first!.jobId)).leaseToken, second!.leaseToken);
      await assert.rejects(database.prisma.deliveryAttempt.update({ where: { id: first!.leaseToken }, data: { errorCode: "changed" } }), (error) => getPostgresErrorCode(error) === "55000");
      await assert.rejects(database.prisma.deliveryAttempt.delete({ where: { id: first!.leaseToken } }), (error) => getPostgresErrorCode(error) === "55000");
      assert.equal((await database.prisma.deliveryAttempt.findUniqueOrThrow({ where: { id: first!.leaseToken } })).errorCode, "http_500");
    });
  });

  test(`${kind}: heartbeat cannot revive expired ownership; expiry is checked after lock acquisition`, async () => {
    await withFixture(async ({ database }) => {
      const outbox = createFencedOutbox(database.prisma, kind);
      const [claim] = await outbox.claimPending(1, 60);
      assert.equal(await outbox.heartbeat(claim!.jobId, claim!.leaseToken, 180), true);
      assert.ok((await row(database, kind, claim!.jobId)).leaseExpiresAt!.getTime() > claim!.leaseExpiresAt.getTime());
      const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
      const blocker = await pool.connect();
      try {
        await blocker.query("BEGIN");
        const name = kind === "motion" ? "motion_commands" : "account_erasure_deliveries";
        const column = kind === "motion" ? "id" : "event_id";
        await blocker.query(`SELECT ${column} FROM ${name} WHERE ${column} = $1 FOR UPDATE`, [claim!.jobId]);
        const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid()::integer AS pid")).rows[0]!.pid;
        const dispatch = outbox.beginDispatch(claim!.jobId, claim!.leaseToken);
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const waiters = await database.prisma.$queryRaw<Array<{ count: number }>>`SELECT count(*)::integer AS count FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
          if (waiters[0]!.count > 0) { blocked = true; break; }
          await delay(10);
        }
        assert.ok(blocked, "dispatch must be waiting on the held row lock");
        await blocker.query(`UPDATE ${name} SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE ${column} = $1`, [claim!.jobId]);
        await blocker.query("COMMIT");
        assert.equal(await dispatch, false);
        assert.equal(await outbox.heartbeat(claim!.jobId, claim!.leaseToken, 60), false);
      } finally {
        await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); await pool.end();
      }
    });
  });

  test(`${kind}: an expired owner cannot complete even before another worker takes over`, async () => {
    await withFixture(async ({ database }) => {
      const outbox = createFencedOutbox(database.prisma, kind);
      const [claim] = await outbox.claimPending(1, 60);
      await outbox.beginDispatch(claim!.jobId, claim!.leaseToken);
      await expire(database, kind, claim!.jobId);
      assert.equal(await outbox.finish(claim!.jobId, claim!.leaseToken, { kind: "delivered" }), false);
      assert.equal((await row(database, kind, claim!.jobId)).status, "pending");
      const [takeover] = await outbox.claimPending(1, 60);
      assert.notEqual(takeover!.leaseToken, claim!.leaseToken);
      assert.equal(takeover!.attemptCount, 2);
    });
  });

  test(`${kind}: leases require their own durable attempts and observations require dispatch`, async () => {
    await withFixture(async ({ database, items }) => {
      const id = jobId(items[0]!, kind);
      const { table, key } = identifiers(kind);
      await assert.rejects(database.prisma.$executeRaw`UPDATE ${table} SET lease_token = ${randomUUID()}::uuid, lease_expires_at = clock_timestamp() + interval '1 minute' WHERE ${key} = ${id}::uuid`, (error) => getPostgresErrorCode(error) === "23514");
      assert.equal((await row(database, kind, id)).leaseToken, null);
      const outbox = createFencedOutbox(database.prisma, kind);
      const [claim] = await outbox.claimPending(1, 60);
      assert.equal(await outbox.finish(id, claim!.leaseToken, { kind: "delivered" }), false);
      await assert.rejects(database.prisma.deliveryAttempt.update({ where: { id: claim!.leaseToken }, data: { motionCommandId: randomUUID() } }), (error) => getPostgresErrorCode(error) === "55000");
      assert.equal(await outbox.beginDispatch(id, randomUUID()), false);
    });
  });
}

test("motion delivery claims OPEN only and preserves seal/cancel commands", async () => {
  await withFixture(async ({ database, items }) => {
    const item = items[0]!;
    await database.prisma.motionCommand.createMany({ data: ["SEAL", "CANCEL"].map((type) => ({
      id: randomUUID(), motionId: item.motionId, type: type as "SEAL" | "CANCEL", createdAt: initialTime,
      nextAttemptAt: initialTime,
    })) });
    const claims = await createMotionDeliveryRepository(database.prisma).claimPending(100, 60);
    assert.equal(claims.length, 1);
    assert.equal(claims[0]!.type, "OPEN"); assert.equal(claims[0]!.commandId, item.commandId);
    const untouched = await database.prisma.motionCommand.findMany({ where: { motionId: item.motionId, type: { in: ["SEAL", "CANCEL"] } } });
    assert.ok(untouched.every((command) => command.leaseToken === null && command.attemptCount === 0));
  });
});

test("fencing migration backfills unknown history without inventing dispatch or changing terminal states", async () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  const client = await pool.connect();
  const schema = `fencing_${randomUUID().replaceAll("-", "")}`;
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query("CREATE TABLE motion_commands (id uuid PRIMARY KEY, status public.motion_command_status NOT NULL, attempt_count integer NOT NULL DEFAULT 0)");
    await client.query("CREATE TABLE account_erasure_deliveries (event_id uuid PRIMARY KEY, status public.account_erasure_delivery_status NOT NULL, attempt_count integer NOT NULL DEFAULT 0)");
    const motion = randomUUID(), erased = randomUUID(), unused = randomUUID();
    await client.query("INSERT INTO motion_commands VALUES ($1, 'pending', 3), ($2, 'pending', 0)", [motion, unused]);
    await client.query("INSERT INTO account_erasure_deliveries VALUES ($1, 'duplicate', 4)", [erased]);
    await client.query(readFileSync(resolve(__dirname, "../../prisma/migrations/20261004100000_fence_core_delivery_attempts/migration.sql"), "utf8"));
    const history = await client.query("SELECT state::text AS state, legacy, initial_lease_expires_at, dispatch_started_at, observed_at, outcome FROM delivery_attempts");
    assert.equal(history.rowCount, 3);
    for (const entry of history.rows) assert.deepEqual(entry, {
      state: "unresolved", legacy: true, initial_lease_expires_at: null,
      dispatch_started_at: null, observed_at: null, outcome: null,
    });
    assert.equal((await client.query("SELECT status::text AS status FROM account_erasure_deliveries")).rows[0].status, "duplicate");
    assert.equal((await client.query("SELECT attempt_count FROM motion_commands WHERE id = $1", [motion])).rows[0].attempt_count, 3);
    assert.equal((await client.query("SELECT attempt_count FROM motion_commands WHERE id = $1", [unused])).rows[0].attempt_count, 0);
  } finally {
    await client.query("ROLLBACK"); await client.query("SET search_path TO public");
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); client.release(); await pool.end();
  }
});

test("fencing migration validation failure rolls back its types and columns", async () => {
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  const client = await pool.connect();
  const schema = `fencing_fail_${randomUUID().replaceAll("-", "")}`;
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}, public`);
    await client.query("CREATE TABLE motion_commands (id uuid PRIMARY KEY, status public.motion_command_status NOT NULL, attempt_count integer NOT NULL DEFAULT 0)");
    await client.query("CREATE TABLE account_erasure_deliveries (event_id uuid PRIMARY KEY, status public.account_erasure_delivery_status NOT NULL, attempt_count integer NOT NULL DEFAULT 0)");
    await client.query("INSERT INTO account_erasure_deliveries VALUES ($1, 'pending', -1)", [randomUUID()]);
    await assert.rejects(
      client.query(readFileSync(resolve(__dirname, "../../prisma/migrations/20261004100000_fence_core_delivery_attempts/migration.sql"), "utf8")),
      (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "23514",
    );
    await client.query("ROLLBACK");
    const columns = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'lease_token'", [schema]);
    assert.equal(columns.rowCount, 0);
    const types = await client.query("SELECT 1 FROM pg_type JOIN pg_namespace ON pg_namespace.oid = pg_type.typnamespace WHERE nspname = $1 AND typname = 'delivery_attempt_state'", [schema]);
    assert.equal(types.rowCount, 0);
    assert.equal((await client.query("SELECT attempt_count FROM account_erasure_deliveries")).rows[0].attempt_count, -1);
  } finally {
    await client.query("ROLLBACK"); await client.query("SET search_path TO public");
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); client.release(); await pool.end();
  }
});
