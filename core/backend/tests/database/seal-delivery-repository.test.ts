import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool } from "pg";
import { createScheduledCloseRepository } from "../../src/modules/motions/close-enqueue";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createSealDeliveryRepository } from "../../src/modules/motions/seal-delivery-repository";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

const hash = "ab".repeat(32), otherHash = "cd".repeat(32);
async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup();
  try { await run(f); } finally { await f.pool.end(); await f.database.disconnect(); }
}
async function setup() {
  const motionId = randomUUID(), organizationId = randomUUID(), userId = randomUUID(), unitId = randomUUID();
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic SEAL persistence" } });
    await prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await prisma.membership.create({ data: { id: randomUUID(), organizationId, unitId, userId, type: "OWNER" } });
    // Genuine historical pre-publication short window. Never edit a published
    // deadline or disable guards; not the >=30-minute full demonstration.
    await prisma.$executeRaw`INSERT INTO motions(id,organization_id,status,vote_type,passing_threshold,quorum_threshold,opens_at,closes_at)
      VALUES(${motionId}::uuid,${organizationId}::uuid,'PUBLISHED','OWNER_VOTING',0.5,0.5,
        clock_timestamp()-interval '1 hour',clock_timestamp()+interval '2 seconds')`;
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try {
    assert.equal(await createMotionsRepository(database.prisma).prepareScheduledOpen(motionId), "created");
    const opening = createMotionDeliveryRepository(database.prisma), [open] = await opening.claimPending(1, 120);
    assert.ok(open); assert.equal(await opening.beginDispatch(open), true);
    assert.equal((await opening.applyResult(open, { kind: "success", txHash: hash }, 1)).applied, true);
    await pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)", [motionId]);
    const close = await createScheduledCloseRepository(database.prisma).prepareScheduledClose(motionId);
    assert.equal(close.kind, "created"); if (close.kind !== "created") throw new Error("Missing SEAL fixture");
    const target = { motionId, commandId: close.commandId };
    const repository = createSealDeliveryRepository(database.prisma, { retryGapSeconds: 1 });
    const snapshot = async () => (await pool.query(`SELECT
      (SELECT to_jsonb(c) FROM motion_commands c WHERE id=$1) AS command,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM delivery_attempts a WHERE motion_command_id=$1) AS attempts`, [target.commandId])).rows[0];
    return { database, pool, target, repository, snapshot };
  } catch (error) { await pool.end(); await database.disconnect(); throw error; }
}

test("SEAL repository: discovery, concurrent claim, one dispatch and atomic anchor acknowledgement without result finalization", async () => {
  await fixture(async (f) => {
    assert.deepEqual(await f.repository.listPendingCandidates(10), [f.target]);
    assert.deepEqual(await f.repository.listPendingCandidates(10, f.target.commandId), []);
    const claims = await Promise.all(Array.from({ length: 4 }, () => f.repository.tryClaim(f.target, 30)));
    const winners = claims.filter((c) => c !== null); assert.equal(winners.length, 1);
    const claim = winners[0]!; assert.equal(claim.attemptCount, 1);
    assert.equal(await f.repository.beginDispatch(claim, 1), true);
    assert.equal(await f.repository.beginDispatch(claim, 1), false);
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "recorded", applied: true });
    const before = await f.snapshot();
    assert.equal(before.command.provider_tx_hash, hash); assert.equal(before.command.status, "delivered");
    assert.equal(before.command.first_confirmed_at, null); assert.equal(before.attempts[0].state, "responded");
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "already-recorded", applied: false });
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, otherHash), { kind: "conflict", applied: false });
    assert.deepEqual(await f.snapshot(), before);
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.target.motionId } })).status, "SEAL_IN_PROGRESS");
    assert.equal(await f.repository.tryClaim(f.target, 30), null);
  });
});

test("SEAL repository: wrong generation/token/target never consumes the rightful observation", async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 30); assert.ok(claim);
    const claimed = await f.snapshot();
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "refused", applied: false });
    assert.deepEqual(await f.snapshot(), claimed, "claimed-only callbacks cannot invent dispatch");
    assert.equal(await f.repository.beginDispatch(claim, 1), true);
    const before = await f.snapshot();
    for (const forged of [{ ...claim, attemptCount: 2 }, { ...claim, leaseToken: randomUUID() }, { ...claim, motionId: randomUUID() }]) {
      assert.deepEqual(await f.repository.recordAcknowledgement(forged, hash), { kind: "refused", applied: false });
      assert.deepEqual(await f.snapshot(), before);
    }
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "recorded", applied: true });
  });
});

for (const dispatched of [false, true]) test(`SEAL repository: takeover preserves ${dispatched ? "dispatching" : "claimed-only"} history and fences old callbacks`, async () => {
  await fixture(async (f) => {
    const first = await f.repository.tryClaim(f.target, dispatched ? 2 : 1); assert.ok(first);
    if (dispatched) {
      assert.equal(await f.repository.beginDispatch(first, 1), true);
    }
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT lease_expires_at FROM motion_commands WHERE id=$1)-clock_timestamp()))+0.02)", [f.target.commandId]);
    const fresh = createSealDeliveryRepository(f.database.prisma, { retryGapSeconds: 1 });
    const second = await fresh.tryClaim(f.target, 30); assert.ok(second); assert.equal(second.attemptCount, 2);
    const before = await f.snapshot();
    assert.equal(before.attempts.find((a: { id: string }) => a.id === first.leaseToken).state, dispatched ? "unresolved" : "claimed");
    assert.equal(await fresh.beginDispatch(first, 1), false);
    assert.deepEqual(await fresh.recordAcknowledgement({ ...second, attemptCount: 1 }, hash), { kind: "refused", applied: false });
    assert.deepEqual(await f.snapshot(), before);
    assert.deepEqual(await fresh.recordAcknowledgement(first, hash), { kind: dispatched ? "stale-owner" : "refused", applied: false });
    assert.deepEqual((await f.snapshot()).command, before.command);
    assert.equal(await fresh.beginDispatch(second, 1), true);
    assert.deepEqual(await fresh.recordAcknowledgement(second, otherHash), { kind: "recorded", applied: true });
  });
});

test("SEAL repository: receipt-write failure rolls back attempt observation and command completion", async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 30); assert.ok(claim);
    assert.equal(await f.repository.beginDispatch(claim, 1), true);
    const before = await f.snapshot();
    await f.pool.query(`CREATE FUNCTION test_seal_receipt_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.type='seal' AND NEW.provider_tx_hash IS NOT NULL THEN RAISE EXCEPTION 'synthetic receipt fault'; END IF;
      RETURN NEW; END $$; CREATE TRIGGER test_seal_receipt_fault BEFORE UPDATE ON motion_commands
      FOR EACH ROW EXECUTE FUNCTION test_seal_receipt_fault()`);
    await assert.rejects(f.repository.recordAcknowledgement(claim, hash));
    assert.deepEqual(await f.snapshot(), before);
    await f.pool.query("DROP TRIGGER test_seal_receipt_fault ON motion_commands; DROP FUNCTION test_seal_receipt_fault()");
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "recorded", applied: true });
  });
});

test("SEAL repository: motion busy skips without a lease, future due/history inconsistency refuse without writes", async () => {
  await fixture(async (f) => {
    const before = await f.snapshot(), blocker = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [f.target.motionId]);
      assert.equal(await f.repository.tryClaim(f.target, 30), null);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    assert.deepEqual(await f.snapshot(), before);
    await f.pool.query("UPDATE motion_commands SET next_attempt_at=clock_timestamp()+interval '1 hour' WHERE id=$1", [f.target.commandId]);
    const future = await f.snapshot(); assert.equal(await f.repository.tryClaim(f.target, 30), null); assert.deepEqual(await f.snapshot(), future);
    await f.pool.query("UPDATE motion_commands SET next_attempt_at=clock_timestamp(),attempt_count=1 WHERE id=$1", [f.target.commandId]);
    const inconsistent = await f.snapshot(); assert.equal(await f.repository.tryClaim(f.target, 30), null); assert.deepEqual(await f.snapshot(), inconsistent);
  });
});

for (const table of ["motion_commands", "delivery_attempts"] as const) test(`SEAL repository: dispatch budget sampled after ${table} wait`, async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 2); assert.ok(claim);
    const blocker = await f.pool.connect();
    let pending: Promise<boolean> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [table === "motion_commands" ? claim.commandId : claim.leaseToken]);
      pending = f.repository.beginDispatch(claim, 1); void pending.catch(() => {});
      const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      let blocked = false;
      for (let i = 0; i < 100; i++) {
        if ((await f.pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])).rows[0].waiting) { blocked = true; break; }
        await delay(5);
      }
      assert.equal(blocked, true, "actual native lock wait observed");
      await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT lease_expires_at FROM motion_commands WHERE id=$1)-clock_timestamp()))+0.01)", [claim.commandId]);
      await blocker.query("COMMIT");
      assert.equal(await pending, false);
      assert.equal((await f.snapshot()).attempts[0].state, "claimed");
    } finally { await blocker.query("ROLLBACK"); await pending?.catch(() => {}); blocker.release(); }
  });
});

test("SEAL repository: durable dispatch-relative spacing survives repository restart and expired lease", async () => {
  await fixture(async (f) => {
    const first = await f.repository.tryClaim(f.target, 2); assert.ok(first);
    assert.equal(await f.repository.beginDispatch(first, 1), true);
    const restarted = createSealDeliveryRepository(f.database.prisma, { retryGapSeconds: 4 });
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT lease_expires_at FROM motion_commands WHERE id=$1)-clock_timestamp()))+0.01)", [first.commandId]);
    const before = await f.snapshot();
    assert.equal(await restarted.tryClaim(f.target, 30), null);
    assert.deepEqual(await f.snapshot(), before);
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT dispatch_started_at+interval '4 seconds' FROM delivery_attempts WHERE id=$1)-clock_timestamp()))+0.01)", [first.leaseToken]);
    const second = await restarted.tryClaim(f.target, 30); assert.ok(second);
    assert.equal(second.attemptCount, 2);
  });
});

test("SEAL repository: observation-trigger wait that exhausts lease retains observation but not canonical completion", async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 2); assert.ok(claim);
    assert.equal(await f.repository.beginDispatch(claim, 1), true);
    await f.pool.query(`CREATE FUNCTION test_seal_observation_delay() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.motion_command_id='${claim.commandId}'::uuid AND NEW.observed_at IS NOT NULL THEN
        PERFORM pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT lease_expires_at FROM motion_commands WHERE id=NEW.motion_command_id)-clock_timestamp()))+0.01);
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_seal_observation_delay BEFORE UPDATE ON delivery_attempts
      FOR EACH ROW EXECUTE FUNCTION test_seal_observation_delay()`);
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "stale-owner", applied: false });
    const after = await f.snapshot();
    assert.equal(after.command.status, "pending"); assert.equal(after.command.provider_tx_hash, null);
    assert.equal(after.attempts[0].state, "responded"); assert.equal(after.attempts[0].outcome, "delivered");
  });
});

test("SEAL repository: requeued OPEN evidence invalidates dispatch and canonical acknowledgement", async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 30); assert.ok(claim);
    await f.pool.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE motion_id=$1 AND type='open'", [f.target.motionId]);
    const before = await f.snapshot();
    assert.equal(await f.repository.beginDispatch(claim, 1), false);
    assert.deepEqual(await f.snapshot(), before);
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "refused", applied: false });
    assert.deepEqual(await f.snapshot(), before);
  });
});

for (const stop of ["requeued OPEN", "CANCEL"] as const) test(`SEAL repository: ${stop} after dispatch retains observation but refuses canonical acknowledgement`, async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 30); assert.ok(claim);
    assert.equal(await f.repository.beginDispatch(claim, 1), true);
    if (stop === "requeued OPEN") {
      await f.pool.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE motion_id=$1 AND type='open'", [f.target.motionId]);
    } else {
      await f.pool.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'cancel',clock_timestamp())", [randomUUID(), f.target.motionId]);
    }
    const before = await f.snapshot();
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "refused", applied: false });
    const after = await f.snapshot();
    assert.deepEqual(after.command, before.command, "stop evidence prevents canonical completion without losing ownership");
    assert.equal(after.command.status, "pending"); assert.equal(after.command.provider_tx_hash, null);
    assert.equal(after.attempts.length, 1);
    assert.equal(after.attempts[0].state, "responded"); assert.equal(after.attempts[0].outcome, "delivered");
    assert.ok(after.attempts[0].observed_at);
    assert.equal(await f.repository.tryClaim(f.target, 30), null);
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "refused", applied: false });
    assert.deepEqual(await f.snapshot(), after, "repeated acknowledgement cannot replace the retained observation");
  });
});

test("SEAL repository: retained conflicting receipt blocks matching owner without replacing immutable evidence", async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 30); assert.ok(claim);
    assert.equal(await f.repository.beginDispatch(claim, 1), true);
    // Storage-compatible competing completion/requeue fixture, not a supported
    // SEAL recovery API. Terminal state must release the lease; restore the
    // matching existing attempt only as an explicit competing-writer fixture.
    await f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2,lease_token=NULL,lease_expires_at=NULL WHERE id=$1", [claim.commandId, otherHash]);
    await f.pool.query("UPDATE motion_commands SET status='pending',completed_at=NULL,lease_token=$2,lease_expires_at=clock_timestamp()+interval '30 seconds' WHERE id=$1", [claim.commandId, claim.leaseToken]);
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "conflict", applied: true });
    const after = await f.snapshot();
    assert.equal(after.command.provider_tx_hash, otherHash); assert.equal(after.command.status, "blocked");
    assert.equal(after.command.last_error_code, "seal_receipt_conflict"); assert.equal(after.command.lease_token, null);
    assert.equal(after.attempts[0].outcome, "blocked");
    assert.equal(await f.repository.tryClaim(f.target, 30), null);
  });
});

test("SEAL repository: CANCEL stop evidence refuses dispatch without rewriting history", async () => {
  await fixture(async (f) => {
    const claim = await f.repository.tryClaim(f.target, 30); assert.ok(claim);
    await f.pool.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'cancel',clock_timestamp())", [randomUUID(), f.target.motionId]);
    const before = await f.snapshot();
    assert.equal(await f.repository.beginDispatch(claim, 1), false);
    assert.deepEqual(await f.repository.recordAcknowledgement(claim, hash), { kind: "refused", applied: false });
    assert.deepEqual(await f.snapshot(), before);
  });
});

test("SEAL repository: legacy and future attempt history cannot authorize a new claim", async () => {
  await fixture(async (f) => {
    await f.pool.query("INSERT INTO delivery_attempts(id,motion_command_id,state,legacy) VALUES($1,$2,'unresolved',true)", [randomUUID(), f.target.commandId]);
    await f.pool.query("UPDATE motion_commands SET attempt_count=1 WHERE id=$1", [f.target.commandId]);
    const before = await f.snapshot();
    assert.equal(await f.repository.tryClaim(f.target, 30), null);
    assert.deepEqual(await f.snapshot(), before);
  });
  await fixture(async (f) => {
    await f.pool.query("INSERT INTO delivery_attempts(id,motion_command_id,created_at,initial_lease_expires_at) VALUES($1,$2,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '2 hours')", [randomUUID(), f.target.commandId]);
    await f.pool.query("UPDATE motion_commands SET attempt_count=1 WHERE id=$1", [f.target.commandId]);
    const before = await f.snapshot();
    assert.equal(await f.repository.tryClaim(f.target, 30), null);
    assert.deepEqual(await f.snapshot(), before);
  });
});
