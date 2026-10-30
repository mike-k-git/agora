import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool, type PoolClient } from "pg";

import { createDatabaseClient } from "../../src/database/prisma";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { BallotActionRefusedError } from "../../src/modules/motions/ballot-action";
import { createBallotAuthorizationRepository } from "../../src/modules/motions/ballot-authorization";
import { createScheduledCloseRepository } from "../../src/modules/motions/close-enqueue";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

const hash = "ab".repeat(32);
const notReady = { kind: "not-ready" };
const invalidEvidence = { kind: "operator-required", errorCode: "invalid_open_evidence" };
const conflict = { kind: "operator-required", errorCode: "close_intent_conflict" };
async function setup(options: { confirm?: boolean; seconds?: number; extraMotionIds?: string[] } = {}) {
  const motionId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), unitId = randomUUID();
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: "synthetic" } });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic close" } });
    await prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId, userId } });
    await prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await prisma.membership.create({ data: { id: randomUUID(), organizationId, unitId, userId, type: "OWNER" } });
    // Genuine pre-publication short-window row; after upgrade its deadline is
    // immutable. No guard disabling or published schedule edits accelerate tests.
    await prisma.$executeRaw`
      INSERT INTO motions(id, organization_id, status, vote_type, passing_threshold, quorum_threshold, opens_at, closes_at)
      VALUES (${motionId}::uuid, ${organizationId}::uuid, 'PUBLISHED', 'OWNER_VOTING', 0.5, 0.5,
        clock_timestamp() - interval '1 hour', clock_timestamp() + ${options.seconds ?? 2} * interval '1 second')
    `;
    for (const id of options.extraMotionIds ?? []) await prisma.$executeRaw`
      INSERT INTO motions(id, organization_id, status, opens_at, closes_at)
      VALUES (${id}::uuid, ${organizationId}::uuid, 'PUBLISHED', clock_timestamp()-interval '1 hour',
        clock_timestamp()+${options.seconds ?? 2} * interval '1 second')
    `;
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try {
    assert.equal(await createMotionsRepository(database.prisma).prepareScheduledOpen(motionId), "created");
    const delivery = createMotionDeliveryRepository(database.prisma);
    const [claim] = await delivery.claimPending(1, 120); assert.ok(claim);
    assert.equal(await delivery.beginDispatch(claim), true);
    const confirm = () => delivery.applyResult(claim, { kind: "success", txHash: hash }, 1);
    if (options.confirm !== false) assert.equal((await confirm()).applied, true);
    const expire = () => pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)", [motionId]);
    return { database, pool, motionId, userId, unitId, commandId: claim.commandId, confirm, delivery, expire,
      repository: createScheduledCloseRepository(database.prisma) };
  } catch (error) { await pool.end(); await database.disconnect(); throw error; }
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function fixture(run: (f: Fixture) => Promise<void>, options: Parameters<typeof setup>[0] = {}) {
  const f = await setup(options);
  try { await run(f); } finally { await f.pool.end(); await f.database.disconnect(); }
}
async function state(f: Fixture) {
  return (await f.pool.query(`SELECT
    (SELECT to_jsonb(m) FROM motions m WHERE id=$1) AS motion,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM motion_commands c WHERE motion_id=$1) AS commands,
    (SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM motion_status_transitions j WHERE motion_id=$1) AS journal`, [f.motionId])).rows[0];
}
async function retained(f: Fixture) {
  return (await f.pool.query(`SELECT
    (SELECT to_jsonb(m)-'status'-'updated_at' FROM motions m WHERE id=$1) AS motion,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM motion_commands c WHERE motion_id=$1 AND type='open') AS opening,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM delivery_attempts a WHERE motion_command_id=$2) AS attempts,
    (SELECT to_jsonb(r) FROM motion_roster_snapshots r WHERE motion_id=$1) AS snapshot,
    (SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM motion_roster_units u WHERE motion_id=$1) AS units,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM motion_roster_authorizations a
      JOIN motion_roster_units u ON u.id=a.roster_unit_id WHERE u.motion_id=$1) AS rights`, [f.motionId, f.commandId])).rows[0];
}
async function locked(f: Fixture, table: "motions" | "motion_commands", id: string, run: (c: PoolClient) => Promise<void>) {
  const blocker = await f.pool.connect();
  try { await blocker.query("BEGIN"); await blocker.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [id]); await run(blocker); }
  finally { await blocker.query("ROLLBACK"); blocker.release(); }
}
async function waiting(pool: Pool, blocker: PoolClient) {
  const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  for (let i = 0; i < 100; i++) {
    if ((await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])).rows[0].waiting) return;
    await delay(10);
  }
  throw new Error("Expected actual close lock wait");
}

test("close enqueue: due confirmed OPEN atomically creates one SEAL/journal and retains all opening evidence", async () => {
  await fixture(async (f) => {
    const before = await retained(f);
    await f.expire();
    const result = await f.repository.prepareScheduledClose(f.motionId);
    assert.equal(result.kind, "created"); if (result.kind !== "created") return;
    const command = await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: result.commandId } });
    assert.equal(command.type, "SEAL"); assert.equal(command.status, "PENDING"); assert.equal(command.attemptCount, 0);
    assert.equal(command.providerTxHash, null); assert.equal(command.firstConfirmedAt, null);
    assert.equal(command.completedAt, null); assert.equal(command.leaseToken, null);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.motionId } })).status, "SEAL_IN_PROGRESS");
    const journal = await f.database.prisma.motionStatusTransition.findMany({ where: { motionId: f.motionId }, orderBy: { id: "asc" } });
    assert.equal(journal.length, 2); assert.equal(journal[1]!.previousStatus, "OPEN");
    assert.equal(journal[1]!.newStatus, "SEAL_IN_PROGRESS"); assert.equal(journal[1]!.actorUserId, null);
    assert.deepEqual(await retained(f), before);
    const after = await state(f);
    assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), { kind: "existing", commandId: result.commandId });
    assert.deepEqual(await state(f), after, "lost-response re-entry changes nothing");
    assert.deepEqual(await f.delivery.claimPending(10, 120), [], "the existing OPEN worker must never claim SEAL");
    await assert.rejects(createBallotAuthorizationRepository(f.database.prisma).authorize({ motionId: f.motionId, userId: f.userId, unitId: f.unitId }),
      (error: unknown) => error instanceof BallotActionRefusedError && error.errorCode === "motion_unavailable");
  });
});

test("close enqueue: not-yet-due and missing targets cause no writes; ballots already stop at deadline without the closer", async () => {
  await fixture(async (f) => {
    const before = await state(f);
    assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), notReady);
    assert.deepEqual(await f.repository.prepareScheduledClose(randomUUID()), notReady);
    assert.deepEqual(await state(f), before);
    await f.expire();
    await assert.rejects(createBallotAuthorizationRepository(f.database.prisma).authorize({ motionId: f.motionId, userId: f.userId, unitId: f.unitId }),
      (error: unknown) => error instanceof BallotActionRefusedError && error.errorCode === "deadline_reached");
    assert.deepEqual(await state(f), before);
  });
});

test("close enqueue: concurrent closers return one created command and preserve its identity", async () => {
  await fixture(async (f) => {
    await f.expire();
    const results = await Promise.all(Array.from({ length: 4 }, () => f.repository.prepareScheduledClose(f.motionId)));
    assert.equal(results.filter((r) => r.kind === "created").length, 1);
    assert.equal(results.filter((r) => r.kind === "existing").length, 3);
    assert.equal(new Set(results.map((r) => "commandId" in r ? r.commandId : null)).size, 1);
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "SEAL" } }), 1);
    assert.equal(await f.database.prisma.motionStatusTransition.count({ where: { motionId: f.motionId, newStatus: "SEAL_IN_PROGRESS" } }), 1);
  });
});

for (const table of ["motions", "motion_commands"] as const) test(`close enqueue: ${table} wait crosses close and uses the post-wait database clock`, async () => {
  await fixture(async (f) => {
    await locked(f, table, table === "motions" ? f.motionId : f.commandId, async (blocker) => {
      const pending = f.repository.prepareScheduledClose(f.motionId);
      await waiting(f.pool, blocker);
      await f.expire(); await blocker.query("COMMIT");
      assert.equal((await pending).kind, "created");
    });
  });
});

test("close enqueue: E3 timely acceptance followed by post-close commit remains normal closing", async () => {
  await fixture(async (f) => {
    await f.pool.query(`CREATE FUNCTION test_close_commit_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF OLD.first_confirmed_at IS NULL AND NEW.first_confirmed_at IS NOT NULL THEN
        PERFORM pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=NEW.motion_id)-clock_timestamp()))+0.02);
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_close_commit_delay BEFORE UPDATE ON motion_commands FOR EACH ROW EXECUTE FUNCTION test_close_commit_delay()`);
    assert.equal((await f.confirm()).applied, true);
    assert.deepEqual((await f.pool.query("SELECT first_confirmed_at < closes_at AS timely, clock_timestamp() > closes_at AS overdue FROM motion_commands c JOIN motions m ON m.id=c.motion_id WHERE c.id=$1", [f.commandId])).rows[0], { timely: true, overdue: true });
    assert.equal((await f.repository.prepareScheduledClose(f.motionId)).kind, "created");
  }, { confirm: false });
});

test("close enqueue: OPEN requeued during a command wait is rechecked before admission", async () => {
  await fixture(async (f) => {
    await f.expire();
    await locked(f, "motion_commands", f.commandId, async (blocker) => {
      const pending = f.repository.prepareScheduledClose(f.motionId);
      await waiting(f.pool, blocker);
      // Models the existing command-only recovery writer, while close already
      // owns the motion. Neither the receipt nor first confirmation is rewritten.
      await blocker.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE id=$1", [f.commandId]);
      await blocker.query("COMMIT");
      assert.deepEqual(await pending, invalidEvidence);
    });
    const after = await state(f);
    assert.equal(after.motion.status, "OPEN");
    assert.equal(after.commands.length, 1);
    assert.equal(after.commands[0].status, "pending");
    assert.equal(after.commands[0].provider_tx_hash, hash);
    assert.equal(after.commands[0].first_confirmation_timely, true);
    assert.equal(after.journal.length, 1);
  });
});

for (const phase of ["claimed", "dispatching", "unresolved"] as const) test(`close enqueue: fresh-client re-entry preserves a leased ${phase} SEAL attempt`, async () => {
  await fixture(async (f) => {
    await f.expire();
    const result = await f.repository.prepareScheduledClose(f.motionId);
    assert.equal(result.kind, "created"); if (result.kind !== "created") return;
    const token = randomUUID();
    // Explicit future-sender fixture, not an implemented SEAL claim/dispatch
    // path. All lease/attempt/history guards stay enabled; no HTTP is performed.
    await f.pool.query(`WITH lease_time AS MATERIALIZED (SELECT clock_timestamp() AS now), leased AS (
      UPDATE motion_commands SET lease_token=$2,lease_expires_at=lease_time.now+interval '2 minutes',
        attempt_count=1,last_error_code='synthetic_retained_retry',next_attempt_at=lease_time.now+interval '1 minute'
      FROM lease_time WHERE id=$1 RETURNING id,lease_expires_at
    ) INSERT INTO delivery_attempts(id,motion_command_id,state,created_at,initial_lease_expires_at,dispatch_started_at)
      SELECT $2,leased.id,$3::delivery_attempt_state,lease_time.now,leased.lease_expires_at,
        CASE WHEN $3='claimed' THEN NULL ELSE lease_time.now END FROM leased CROSS JOIN lease_time`,
    [result.commandId, token, phase]);
    const before = await state(f);
    const attempts = await f.pool.query("SELECT to_jsonb(a) AS evidence FROM delivery_attempts a WHERE motion_command_id=$1 ORDER BY id", [result.commandId]);
    const fresh = createDatabaseClient(publicationDatabaseUrl(f.database));
    try {
      const restarted = createScheduledCloseRepository(fresh.prisma);
      assert.deepEqual(await restarted.listDueCloseCandidates(100), []);
      assert.deepEqual(await restarted.prepareScheduledClose(f.motionId), { kind: "existing", commandId: result.commandId });
    } finally { await fresh.disconnect(); }
    assert.deepEqual(await state(f), before, "re-entry cannot reset lease, generation, retry schedule, error or journal");
    assert.deepEqual((await f.pool.query("SELECT to_jsonb(a) AS evidence FROM delivery_attempts a WHERE motion_command_id=$1 ORDER BY id", [result.commandId])).rows, attempts.rows);
    // Claim exclusion is tested above with a due, unleased SEAL. This fixture's
    // live lease/future retry time independently exclude it, regardless of type.
  });
});

for (const evidence of ["unknown", "late", "equality", "before-freeze", "requeued"] as const) test(`close enqueue: ${evidence} confirmation cannot be inferred from OPEN status`, async () => {
  await fixture(async (f) => {
    if (evidence === "requeued") await f.delivery.requeueTerminal(f.commandId);
    else if (evidence === "late") { await f.expire(); assert.equal((await f.confirm()).applied, true); }
    else if (evidence !== "unknown") {
      // Deliberately inconsistent import, not a supported completion writer. The
      // installed guards remain active; a bare true flag must not override SQL time.
      await f.pool.query(`UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2,
        lease_token=NULL,lease_expires_at=NULL,
        first_confirmation_timely=true,first_confirmed_at=${evidence === "equality" ? "(SELECT closes_at FROM motions WHERE id=$3)" : "(SELECT frozen_at-interval '1 microsecond' FROM motion_roster_snapshots WHERE motion_id=$3)"}
        WHERE id=$1`, [f.commandId, hash, f.motionId]);
    }
    if (evidence === "unknown" || evidence === "late") assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), notReady);
    await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status: "OPEN" } });
    await f.expire(); const before = await state(f);
    assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), invalidEvidence);
    assert.deepEqual(await state(f), before);
  }, { confirm: evidence === "requeued" });
});

for (const intent of ["metadata", "cancel-command", "operator-intent"] as const) test(`close enqueue: existing ${intent} prevents competing SEAL`, async () => {
  await fixture(async (f) => {
    if (intent === "metadata") await f.database.prisma.motion.update({ where: { id: f.motionId }, data: {
      cancelReason: "Synthetic cancellation", cancelledAt: new Date(), cancelledByUserId: f.userId,
    } });
    else if (intent === "cancel-command") await f.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId: f.motionId, type: "CANCEL", createdAt: new Date() } });
    else await f.database.prisma.motionCancellationRequest.create({ data: { id: randomUUID(), motionId: f.motionId,
      expectedFence: "a".repeat(64), reasonCode: "voting_never_opened", actorUid: 1000, actorGid: 1000, route: "remote" } });
    await f.expire(); const before = await state(f);
    assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), notReady);
    assert.deepEqual(await state(f), before);
  });
});

test("close enqueue: cancellation writer owns the motion lock first; close cannot race an absent CANCEL row", async () => {
  await fixture(async (f) => {
    // Tests the agreed writer protocol, not an implemented public admin-cancel API.
    await locked(f, "motions", f.motionId, async (blocker) => {
      await blocker.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'cancel',clock_timestamp())", [randomUUID(), f.motionId]);
      const pending = f.repository.prepareScheduledClose(f.motionId);
      await waiting(f.pool, blocker); await f.expire(); await blocker.query("COMMIT");
      assert.deepEqual(await pending, notReady);
    });
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "SEAL" } }), 0);
  });
});

test("close enqueue: waiting cancellation writer rechecks status/deadline/intent after close wins", async () => {
  await fixture(async (f) => {
    await f.expire();
    // Disposable trigger parks close at its INSERT while it owns the motion lock.
    // The competing test writer must wait, then make its admission query afresh.
    await f.pool.query(`CREATE FUNCTION test_close_pause() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.type='seal' THEN PERFORM pg_advisory_xact_lock(192192); END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_close_pause BEFORE INSERT ON motion_commands FOR EACH ROW EXECUTE FUNCTION test_close_pause()`);
    const blocker = await f.pool.connect(), cancellation = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT pg_advisory_xact_lock(192192)");
      const close = f.repository.prepareScheduledClose(f.motionId);
      await waiting(f.pool, blocker);
      await cancellation.query("BEGIN");
      const cancelPid = (await cancellation.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      const lock = cancellation.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [f.motionId]);
      // Observe actual contention, not a timing-only sleep or hypothetical order.
      let cancelWaiting = false;
      for (let i = 0; i < 100; i++) {
        if ((await f.pool.query("SELECT cardinality(pg_blocking_pids($1))>0 AS waiting", [cancelPid])).rows[0].waiting) {
          cancelWaiting = true; break;
        }
        await delay(10);
      }
      assert.equal(cancelWaiting, true);
      await blocker.query("COMMIT"); assert.equal((await close).kind, "created"); await lock;
      const refused = await cancellation.query(`UPDATE motions SET cancel_reason='Synthetic',cancelled_at=clock_timestamp(),cancelled_by_user_id=$2
        WHERE id=$1 AND status IN ('PUBLISHED','OPEN') AND clock_timestamp()<closes_at
          AND NOT EXISTS(SELECT 1 FROM motion_commands WHERE motion_id=$1 AND type='seal')`, [f.motionId, f.userId]);
      assert.equal(refused.rowCount, 0); await cancellation.query("COMMIT");
    } finally {
      await blocker.query("ROLLBACK"); await cancellation.query("ROLLBACK"); blocker.release(); cancellation.release();
    }
    assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: f.motionId, type: "CANCEL" } }), 0);
  });
});

test("close enqueue: insert failure and journal failure roll back all close-side effects", async () => {
  await fixture(async (f) => {
    await f.expire(); const before = await state(f);
    await assert.rejects(createScheduledCloseRepository(f.database.prisma, { createId: () => f.commandId }).prepareScheduledClose(f.motionId));
    assert.deepEqual(await state(f), before);
    await f.pool.query(`CREATE FUNCTION test_close_journal_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      RAISE EXCEPTION 'synthetic journal failure'; END $$;
      CREATE TRIGGER test_close_journal_failure BEFORE INSERT ON motion_status_transitions FOR EACH ROW EXECUTE FUNCTION test_close_journal_failure()`);
    await assert.rejects(f.repository.prepareScheduledClose(f.motionId));
    assert.deepEqual(await state(f), before);
  });
});

for (const table of ["motions", "motion_commands"] as const) test(`close enqueue: bounded ${table} lock timeout leaves no command or transition`, async () => {
  await fixture(async (f) => {
    await f.expire(); const before = await state(f);
    const repository = createScheduledCloseRepository(f.database.prisma, { lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 100 } });
    await locked(f, table, table === "motions" ? f.motionId : f.commandId, async () => {
      await assert.rejects(repository.prepareScheduledClose(f.motionId), UserLifecycleTimeoutError);
    });
    assert.deepEqual(await state(f), before);
  });
});

test("close enqueue: inconsistent existing intent is operator work, never repaired or reset", async () => {
  await fixture(async (f) => {
    await f.expire();
    const sealId = randomUUID();
    await f.database.prisma.motionCommand.create({ data: { id: sealId, motionId: f.motionId, type: "SEAL", createdAt: new Date() } });
    assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), conflict);
    await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status: "SEAL_FAILED" } });
    await f.database.prisma.motionCommand.update({ where: { id: sealId }, data: {
      status: "BLOCKED", completedAt: new Date(), lastErrorCode: "synthetic_operator_stop",
    } });
    const before = await state(f);
    assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), { kind: "existing", commandId: sealId });
    assert.deepEqual(await state(f), before, "does not resume SEAL_FAILED or requeue the blocked command");
  });
});

test("close enqueue: finalizing without SEAL never gains fabricated intent", async () => {
  await fixture(async (f) => {
    await f.expire();
    for (const status of ["SEAL_IN_PROGRESS", "SEAL_FAILED"] as const) {
      await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status } });
      const before = await state(f);
      assert.deepEqual(await f.repository.prepareScheduledClose(f.motionId), { kind: "operator-required", errorCode: "invalid_close_state" });
      assert.deepEqual(await state(f), before);
    }
  });
});

test("close enqueue: legacy terminal rows without aggregates never gain fabricated SEAL intent", async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    for (const [i, status] of ["CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM"].entries()) {
      await prisma.$executeRawUnsafe("INSERT INTO motions(id,status) VALUES ($1::uuid,$2::motion_status)", ids[i], status);
    }
  });
  try {
    for (const id of ids) {
      assert.deepEqual(await createScheduledCloseRepository(database.prisma).prepareScheduledClose(id), notReady);
      assert.equal(await database.prisma.motionCommand.count({ where: { motionId: id } }), 0);
      assert.equal(await database.prisma.motionDecisionAggregate.count({ where: { motionId: id } }), 0);
    }
  } finally { await database.disconnect(); }
});

test("close enqueue: keyset discovery advances past blocked records and never claims a command", async () => {
  const blockedId = "00000000-0000-4000-8000-000000000001";
  await fixture(async (f) => {
    await f.database.prisma.motion.update({ where: { id: blockedId }, data: { status: "OPEN" } });
    assert.deepEqual(await f.repository.listDueCloseCandidates(1), []);
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT max(closes_at) FROM motions)-clock_timestamp()))+0.01)");
    assert.deepEqual(await f.repository.listDueCloseCandidates(1), [blockedId]);
    assert.deepEqual(await f.repository.prepareScheduledClose(blockedId), invalidEvidence);
    assert.deepEqual(await f.repository.listDueCloseCandidates(1, blockedId), [f.motionId]);
    assert.deepEqual(await f.repository.listDueCloseCandidates(1, f.motionId), []);
    const before = await state(f);
    assert.deepEqual(await f.repository.listDueCloseCandidates(100), [blockedId, f.motionId]);
    assert.deepEqual(await state(f), before);
    await f.repository.prepareScheduledClose(f.motionId);
    assert.deepEqual(await f.repository.listDueCloseCandidates(100), [blockedId]);
  }, { extraMotionIds: [blockedId] });
});
