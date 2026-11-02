import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool, type PoolClient } from "pg";

import { createAuthRepository } from "../../src/modules/auth/repository";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { BallotActionRefusedError, createBallotActionService } from "../../src/modules/motions/ballot-action";
import { createBallotAuthorizationRepository } from "../../src/modules/motions/ballot-authorization";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createVmsBallotClient } from "../../src/modules/motions/vms-ballot-client";
import { createVmsUserTokenSigner } from "../../src/modules/motions/vms-user-token";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";
import { syntheticDecisionAggregate } from "../helpers/decision-aggregate";

const hash = "ab".repeat(32);
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");

async function setup(options: { confirm?: boolean; canonical?: boolean; closesInSeconds?: number; fractionalDeadline?: boolean } = {}) {
  const [admin, owner, coowner, outsider, organizationId, unitId, otherUnitId, motionId] = Array.from({ length: 8 }, () => randomUUID()) as [string,string,string,string,string,string,string,string];
  const database = await createPublicationTestDatabase(async (db) => {
    for (const id of [admin, owner, coowner, outsider]) await db.prisma.user.create({ data: { id, email: `${id}@example.test`, passwordHash: "synthetic" } });
    await db.prisma.organization.create({ data: { id: organizationId, name: "Ballot authorization synthetic" } });
    await db.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId: admin, organizationId } });
    for (const [id, number] of [[unitId, "1"], [otherUnitId, "2"]]) await db.prisma.unit.create({ data: { id: id!, organizationId, number: number! } });
    for (const [userId, unit] of [[owner, unitId], [coowner, unitId], [owner, otherUnitId]]) {
      await db.prisma.membership.create({ data: { id: randomUUID(), organizationId, userId: userId!, unitId: unit!, type: "OWNER", validFrom: new Date(Date.now() - 60_000) } });
    }
    // Short-window/unknown-evidence cases are genuine pre-publication legacy rows.
    // Normal canonical composition below publishes a complete new draft instead.
    await db.prisma.motion.create({ data: {
      id: motionId, organizationId, status: options.canonical ? "DRAFT" : "PUBLISHED",
      title: "Ballot preflight", description: "YES approves; NO keeps the current situation.",
      createdByUserId: admin, createdAt: new Date(), updatedAt: new Date(), voteType: "OWNER_VOTING",
      passingThreshold: "0.5000", quorumThreshold: "0.5000",
      opensAt: new Date(Date.now() + (options.canonical ? 1_000 : -60_000)),
      closesAt: new Date(Date.now() + (options.canonical ? 1_801_000 : (options.closesInSeconds ?? 3600) * 1000)),
    } });
    if (options.fractionalDeadline) await db.prisma.$executeRaw`
      UPDATE motions SET closes_at = date_trunc('second', clock_timestamp()) + interval '3.9 seconds'
      WHERE id = ${motionId}::uuid
    `;
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try {
    if (options.canonical) {
      assert.equal((await createMotionPublicationRepository(database.prisma).publish(admin, motionId))?.status, "PUBLISHED");
      await pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT opens_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)", [motionId]);
    }
    assert.equal(await createMotionsRepository(database.prisma).prepareScheduledOpen(motionId), "created");
    const delivery = createMotionDeliveryRepository(database.prisma);
    const command = await database.prisma.motionCommand.findFirstOrThrow({ where: { motionId, type: "OPEN" } });
    if (options.confirm !== false) {
      const [claim] = await delivery.claimPending(1,120); assert.ok(claim);
      assert.equal(await delivery.beginDispatch(claim), true);
      assert.equal((await delivery.applyResult(claim, { kind: "success", txHash: hash }, 1)).applied, true);
    }
    const target = { userId: owner, motionId, unitId };
    const repository = createBallotAuthorizationRepository(database.prisma);
    const expire = () => pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT closes_at FROM motions WHERE id=$1)-clock_timestamp()))+0.01)", [motionId]);
    const erase = (userId = owner) => createAuthRepository(database.prisma).eraseAccount({ userId, eventId: randomUUID(), passwordHash: "synthetic" });
    return { database, pool, admin, owner, coowner, outsider, organizationId, unitId, otherUnitId, motionId, commandId: command.id, target, repository, delivery, expire, erase };
  } catch (error) { await pool.end(); await database.disconnect(); throw error; }
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function fixture(run: (f: Fixture) => Promise<void>, options: Parameters<typeof setup>[0] = {}) {
  const f = await setup(options);
  try { await run(f); } finally { await f.pool.end(); await f.database.disconnect(); }
}
function refused(code: "access_refused" | "motion_unavailable" | "deadline_reached") {
  return (error: unknown) => error instanceof BallotActionRefusedError && error.errorCode === code;
}
async function waiting(pool: Pool, minimum = 1) {
  for (let i = 0; i < 100; i++) {
    const result = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()");
    if ((result.rowCount ?? 0) >= minimum) return;
    await delay(10);
  }
  throw new Error("Expected actual DB lock wait");
}
async function lock(f: Fixture, table: string, id: string, run: (blocker: PoolClient) => Promise<void>) {
  assert.ok(["motions", "users", "motion_commands"].includes(table));
  const blocker = await f.pool.connect();
  try { await blocker.query("BEGIN"); await blocker.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [id]); await run(blocker); }
  finally { await blocker.query("ROLLBACK"); blocker.release(); }
}

test("ballot DB: canonical publication/confirmed OPEN authorizes explicit multi-unit/co-owner rights only", async () => {
  await fixture(async (f) => {
    const closesAt = (await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.motionId } })).closesAt;
    assert.deepEqual(await f.repository.authorize(f.target), { closesAt });
    assert.deepEqual(await f.repository.authorize({ ...f.target, unitId: f.otherUnitId }), { closesAt });
    assert.deepEqual(await f.repository.authorize({ ...f.target, userId: f.coowner }), { closesAt });
    await f.database.prisma.invite.create({ data: { id: randomUUID(), email: `${f.outsider}@example.test`,
      organizationId: f.organizationId, unitId: f.unitId, role: "OWNER", tokenHash: randomUUID(), expiresAt: new Date(Date.now()+3600000) } });
    for (const target of [
      { ...f.target, userId: f.admin }, { ...f.target, userId: f.outsider },
      { ...f.target, userId: f.coowner, unitId: f.otherUnitId },
      { ...f.target, userId: randomUUID() }, { ...f.target, motionId: randomUUID() },
      { ...f.target, unitId: randomUUID() }, { ...f.target, unitId: "" },
    ]) await assert.rejects(f.repository.authorize(target), refused("access_refused"));
    await f.database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId: f.owner, organizationId: f.organizationId } });
    assert.deepEqual(await f.repository.authorize(f.target), { closesAt }, "admin standing does not erase separate resident rights");
  }, { canonical: true });
});

test("ballot DB: ended live membership neither replaces nor revokes frozen authority; new membership grants nothing", async () => {
  await fixture(async (f) => {
    await f.database.prisma.membership.updateMany({ where: { userId: f.owner }, data: { validTo: new Date() } });
    await f.repository.authorize(f.target);
    await f.database.prisma.membership.create({ data: { id: randomUUID(), organizationId: f.organizationId, unitId: f.unitId, userId: f.outsider, type: "OWNER" } });
    await assert.rejects(f.repository.authorize({ ...f.target, userId: f.outsider }), refused("access_refused"));
    await f.erase();
    await assert.rejects(f.repository.authorize(f.target), refused("access_refused"));
    await f.repository.authorize({ ...f.target, userId: f.coowner });
  });
});

test("ballot DB: status-only OPEN and an unclassified stored receipt cannot authorize", async () => {
  await fixture(async (f) => {
    await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
    await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status: "OPEN" } });
    await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
    await f.database.prisma.motionCommand.update({ where: { id: f.commandId }, data: { status: "DELIVERED", providerTxHash: hash, completedAt: new Date() } });
    await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
  }, { confirm: false });
});

test("ballot DB: a real late receipt cannot authorize even if a stale writer forces OPEN status", async () => {
  await fixture(async (f) => {
    await f.expire();
    const [claim] = await f.delivery.claimPending(1,120); assert.ok(claim);
    assert.equal(await f.delivery.beginDispatch(claim), true);
    assert.equal((await f.delivery.applyResult(claim, { kind: "success", txHash: hash }, 1)).applied, true);
    assert.equal((await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: f.commandId } })).firstConfirmationTimely, false);
    await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status: "OPEN" } });
    await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
  }, { confirm: false, closesInSeconds: 1 });
});

test("ballot DB: precise evidence equality is late, not authorized by a bare timely flag", async () => {
  await fixture(async (f) => {
    await f.expire();
    // Deliberately inconsistent imported evidence, not a supported confirmation
    // writer: a boolean alone must not substitute for native SQL comparison.
    await f.pool.query(`UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2,
      first_confirmation_timely=true,first_confirmed_at=(SELECT closes_at FROM motions WHERE id=$3)
      WHERE id=$1`,[f.commandId,hash,f.motionId]);
    await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status: "OPEN" } });
    await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
  }, { confirm: false, closesInSeconds: 1 });
});

test("ballot DB: conservative fractional-second cutoff refuses while the exact published deadline is still future", async () => {
  await fixture(async (f) => {
    await f.repository.authorize(f.target);
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT date_trunc('second',closes_at) FROM motions WHERE id=$1)-clock_timestamp()))+0.01)",[f.motionId]);
    await assert.rejects(f.repository.authorize(f.target), refused("deadline_reached"));
    assert.equal((await f.pool.query("SELECT clock_timestamp()<closes_at AS remaining FROM motions WHERE id=$1",[f.motionId])).rows[0].remaining,true);
  }, { fractionalDeadline: true });
});

for (const evidence of ["false-timeliness", "malformed-receipt"] as const) {
  test(`ballot DB: ${evidence} evidence is refused without bypassing database guards`, async () => {
    await fixture(async (f) => {
      const write = f.pool.query(`UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2,
        first_confirmation_timely=$3,first_confirmed_at=clock_timestamp() WHERE id=$1`,
        [f.commandId, evidence === "malformed-receipt" ? "not-a-verified-hash" : hash, evidence !== "false-timeliness"]);
      if (evidence === "malformed-receipt") await assert.rejects(write, { code: "23514", constraint: "motion_commands_receipt_check" });
      else await write;
      await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { status: "OPEN" } });
      await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
    }, { confirm: false });
  });
}

for (const kind of ["CANCEL", "SEAL", "metadata", "operator-intent", "closed", "requeued"] as const) {
  test(`ballot DB: ${kind} evidence refuses despite previous timely confirmation`, async () => {
    await fixture(async (f) => {
      if (kind === "CANCEL" || kind === "SEAL") {
        await f.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId: f.motionId, type: kind, createdAt: new Date() } });
      } else if (kind === "metadata") {
        await f.database.prisma.motion.update({ where: { id: f.motionId }, data: { cancelReason: "Synthetic stop", cancelledAt: new Date(), cancelledByUserId: f.admin } });
      } else if (kind === "operator-intent") {
        await f.database.prisma.motionCancellationRequest.create({ data: { id: randomUUID(), motionId: f.motionId, expectedFence: "a".repeat(64), reasonCode: "voting_never_opened", actorUid: 1000, actorGid: 1000, route: "remote" } });
      } else if (kind === "closed") {
        await f.database.prisma.$transaction(async (tx) => {
          await syntheticDecisionAggregate(tx, f.motionId);
          await tx.motion.update({ where: { id: f.motionId }, data: { status: "CLOSED_YES" } });
        });
      } else await f.delivery.requeueTerminal(f.commandId);
      await assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
    });
  });
}

for (const table of ["motions", "users", "motion_commands"] as const) {
  test(`ballot DB: ${table} lock wait consumes the actual deadline, without schedule mutation`, async () => {
    await fixture(async (f) => {
      await lock(f, table, table === "motions" ? f.motionId : table === "users" ? f.owner : f.commandId, async (blocker) => {
        const pending = f.repository.authorize(f.target);
        const assertion = assert.rejects(pending, refused("deadline_reached"));
        await waiting(f.pool); await f.expire(); await blocker.query("COMMIT"); await assertion;
      });
    }, { closesInSeconds: 2 });
  });
}

test("ballot DB: queued cancellation commits before motion lock grant and cannot yield stale permission", async () => {
  await fixture(async (f) => {
    await lock(f, "motions", f.motionId, async (blocker) => {
      const assertion = assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
      await waiting(f.pool);
      await blocker.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'cancel',clock_timestamp())", [randomUUID(), f.motionId]);
      await blocker.query("COMMIT"); await assertion;
    });
  });
});

test("ballot DB: real erasure queued first is observed after lifecycle wait", async () => {
  await fixture(async (f) => {
    await lock(f, "users", f.owner, async (blocker) => {
      const erased = f.erase(); await waiting(f.pool);
      const assertion = assert.rejects(f.repository.authorize(f.target), refused("access_refused"));
      await waiting(f.pool, 2); await blocker.query("COMMIT");
      assert.equal(await erased, "erased"); await assertion;
    });
  });
});

test("ballot DB: terminal command requeue committed during a command wait prevents stale permission", async () => {
  await fixture(async (f) => {
    await lock(f, "motion_commands", f.commandId, async (blocker) => {
      const assertion = assert.rejects(f.repository.authorize(f.target), refused("motion_unavailable"));
      await waiting(f.pool);
      await blocker.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE id=$1",[f.commandId]);
      await blocker.query("COMMIT"); await assertion;
    });
  });
});

test("ballot DB: direct caller target mutation during a lock wait cannot replace the captured identity", async () => {
  await fixture(async (f) => {
    await lock(f, "motions", f.motionId, async (blocker) => {
      const input = { ...f.target };
      const pending = f.repository.authorize(input);
      await waiting(f.pool); input.userId = f.outsider; input.unitId = randomUUID();
      await blocker.query("COMMIT");
      assert.ok((await pending).closesAt instanceof Date);
    });
  });
});

test("ballot DB: bounded lock contention leaves no writes and service sends/signs nothing", async () => {
  await fixture(async (f) => {
    const repository = createBallotAuthorizationRepository(f.database.prisma, { lifecycleTimeouts: { lockTimeoutMs: 40, statementTimeoutMs: 100 } });
    let signs = 0, sends = 0;
    const service = createBallotActionService({ authorize: repository.authorize,
      signer: { async issueForMotion() { signs++; throw new Error("must not sign"); } },
      client: { requestTimeoutMs: 1000, async cast() { sends++; throw new Error("must not send"); }, async withdraw() { sends++; throw new Error("must not send"); } },
    });
    const before = await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: f.commandId } });
    await lock(f, "motions", f.motionId, async () => {
      await assert.rejects(repository.authorize(f.target), UserLifecycleTimeoutError);
      assert.deepEqual(await service.act({ ...f.target, operation: "cast", choice: "yes" }), { kind: "operator", errorCode: "ballot_preflight_failure" });
    });
    assert.equal(signs,0); assert.equal(sends,0);
    assert.deepEqual(await f.database.prisma.motionCommand.findUniqueOrThrow({ where: { id: f.commandId } }), before);
    await repository.authorize(f.target);
  });
});

for (const operation of ["cast", "withdraw"] as const) {
  test(`ballot DB + ${operation}: fresh-token retry rechecks committed stop evidence and leaves no lock across HTTP`, async () => {
    await fixture(async (f) => {
      let sends = 0, signs = 0;
      const signer = createVmsUserTokenSigner({ privateKeyBase64 });
      const client = createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 1000, fetch: async () => {
        sends++;
        const writer = await f.pool.connect();
        try {
          await writer.query("BEGIN"); await writer.query("SET LOCAL lock_timeout='100ms'");
          await writer.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE",[f.motionId]);
          await writer.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[f.owner]);
          await writer.query("SELECT id FROM motion_commands WHERE id=$1 FOR UPDATE",[f.commandId]);
          await writer.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'seal',clock_timestamp())",[randomUUID(),f.motionId]);
          await writer.query("COMMIT");
        } finally { await writer.query("ROLLBACK"); writer.release(); }
        return new Response(JSON.stringify({ detail: "invalid_token" }),{status:401});
      } });
      const service = createBallotActionService({ authorize: f.repository.authorize, client,
        signer: { async issueForMotion(input) { signs++; return signer.issueForMotion(input); } } });
      const action = operation === "cast" ? { ...f.target, operation, choice: "yes" } : { ...f.target, operation };
      assert.deepEqual(await service.act(action), { kind: "refused", errorCode: "motion_unavailable" });
      assert.equal(sends,1); assert.equal(signs,1);
    });
  });
}

test("ballot DB + client: actual erasure after first send makes terminal 403 a safe refusal, not a resend", async () => {
  await fixture(async (f) => {
    let sends = 0;
    const client = createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 1000, fetch: async () => {
      sends++; await f.erase();
      return new Response(JSON.stringify({ detail: "voter is not authorized for this unit" }), { status: 403 });
    } });
    const service = createBallotActionService({ authorize: f.repository.authorize, client, signer: createVmsUserTokenSigner({ privateKeyBase64 }) });
    assert.deepEqual(await service.act({ ...f.target, operation: "withdraw" }), { kind: "refused", errorCode: "access_refused" });
    assert.equal(sends,1);
  });
});

test("ballot DB + client: successful fresh-token retry/cast/change/withdraw stays ephemeral with immutable request identity", async () => {
  await fixture(async (f) => {
    const snapshotSql = `SELECT 'motion' kind,to_jsonb(m) value FROM motions m
      UNION ALL SELECT 'command',to_jsonb(c) FROM motion_commands c
      UNION ALL SELECT 'journal',to_jsonb(j) FROM motion_status_transitions j
      UNION ALL SELECT 'notice',to_jsonb(n) FROM notifications n
      UNION ALL SELECT 'unit',to_jsonb(u) FROM motion_roster_units u
      UNION ALL SELECT 'authorization',to_jsonb(a) FROM motion_roster_authorizations a
      ORDER BY 1,2`;
    const before = (await f.pool.query(snapshotSql)).rows;
    const calls: Array<{ url: string; body: RequestInit["body"] }> = [];
    const statuses = [401,201,200,201,204];
    let signs = 0;
    const signer = createVmsUserTokenSigner({ privateKeyBase64 });
    const client = createVmsBallotClient({ baseUrl: "http://vms:8000", requestTimeoutMs: 1000, fetch: async (url,init) => {
      calls.push({url:String(url),body:init?.body});
      const status = statuses.shift(); assert.ok(status);
      const choice = init?.body ? JSON.parse(String(init.body)).choice : undefined;
      return new Response(status===204 ? null : JSON.stringify(status===401 ? {detail:"invalid_token"} : {
        motion_id:f.motionId,unit_id:f.unitId,choice,salt:hash,leaf_hash:"cd".repeat(32),
      }),{status});
    } });
    const service = createBallotActionService({authorize:f.repository.authorize,client,
      signer:{async issueForMotion(input){signs++;return signer.issueForMotion(input);}}});
    for (const choice of ["yes","yes","no"] as const) assert.equal((await service.act({...f.target,operation:"cast",choice})).kind,"success");
    assert.deepEqual(await service.act({...f.target,operation:"withdraw"}),{kind:"success",operation:"withdraw",status:204});
    assert.equal(signs,5); assert.equal(calls.length,5);
    assert.deepEqual(calls[0],calls[1]);
    assert.equal(calls.at(-1)!.body,undefined);
    assert.deepEqual((await f.pool.query(snapshotSql)).rows,before,"Core stores no ballot/receipt or action outbox");
  });
});
