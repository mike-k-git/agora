import { createScheduledResultService } from "../../src/modules/motions/scheduled-results";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool, type PoolClient } from "pg";
import { jwtVerify } from "jose";
import { createDecisionResultFlow } from "../../src/modules/motions/decision-result-flow";

import type { Prisma, PrismaClient } from "../../src/generated/prisma/client";
import { getPostgresErrorCode } from "../../src/database/errors";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createDecisionFinalization } from "../../src/modules/motions/decision-finalization";
import { fixture as verifierFixture, resign, signDigest, testBlock, testWriter } from "../helpers/decision-verifier-fixture";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

// Real Core DB + actual decision verifier + synthetic signer/RPC. Historical
// one-hour windows; no wall-clock/provider/browser/Fuji acceptance claimed.
async function setup(options: { status?: "SEAL_IN_PROGRESS" | "CLOSED_YES"; confirm?: boolean; seal?: boolean } = {}) {
  const crypto = verifierFixture(), { context } = crypto;
  const userId = randomUUID(), organizationId = randomUUID(), openId = randomUUID(), sealId = randomUUID();
  const now = Date.now(), frozenAt = new Date(now - 90 * 60_000), confirmedAt = new Date(now - 80 * 60_000);
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, passwordHash: "synthetic" } });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic finalization" } });
    await prisma.motion.create({ data: { id: context.motionId, organizationId, createdByUserId: userId,
      status: options.status ?? "SEAL_IN_PROGRESS", voteType: "OWNER_VOTING", passingThreshold: context.threshold,
      quorumThreshold: context.quorumThreshold, opensAt: new Date(now - 120 * 60_000), closesAt: new Date(now - 60 * 60_000),
      updatedAt: new Date(now - 60 * 60_000) } });
    await prisma.$transaction(async (tx) => {
      await tx.motionRosterSnapshot.create({ data: { motionId: context.motionId, organizationId,
        passingThreshold: context.threshold, quorumBasis: "HEADCOUNT", quorumThreshold: context.quorumThreshold, frozenAt } });
      for (const unit of context.units) {
        const rosterId = randomUUID();
        await tx.unit.create({ data: { id: unit.unitId, organizationId, number: unit.unitId } });
        await tx.motionRosterUnit.create({ data: { id: rosterId, motionId: context.motionId, unitId: unit.unitId, weight: unit.weight } });
        await tx.motionRosterAuthorization.create({ data: { id: randomUUID(), rosterUnitId: rosterId, userId } });
      }
      await tx.motionCommand.create({ data: { id: openId, motionId: context.motionId, type: "OPEN", status: "DELIVERED",
        createdAt: frozenAt, completedAt: confirmedAt, providerTxHash: "11".repeat(32),
        ...(options.confirm === false ? {} : { firstConfirmedAt: confirmedAt, firstConfirmationTimely: true }) } });
    });
  });
  try {
    if (options.seal !== false) await database.prisma.motionCommand.create({ data: { id: sealId, motionId: context.motionId,
      type: "SEAL", status: "DELIVERED", providerTxHash: context.sealTxHash, createdAt: new Date(now - 60 * 60_000), completedAt: new Date() } });
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
    const writer = createDecisionFinalization(database.prisma, { verification: crypto.options });
    return { database, pool, crypto, writer, motionId: context.motionId, openId, sealId };
  } catch (error) { await database.disconnect(); throw error; }
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function fixture(run: (f: Fixture) => Promise<void>, options: Parameters<typeof setup>[0] = {}) {
  const f = await setup(options);
  try { await run(f); } finally { try { await f.pool.end(); } finally { await f.database.disconnect(); } }
}
async function capture(f: Fixture) {
  const result = await f.writer.capture(f.motionId); assert.equal(result.kind, "captured");
  if (result.kind !== "captured") throw new Error("Expected captured context");
  return result.handle;
}
async function verify(f: Fixture, captured: unknown) {
  const result = await f.writer.verify(captured, f.crypto.tally); assert.equal(result.kind, "verified", JSON.stringify(result));
  if (result.kind !== "verified") throw new Error("Expected actual verified capability");
  return result.handle;
}
async function stored(f: Fixture) {
  return (await f.pool.query(`SELECT
    (SELECT to_jsonb(m) FROM motions m WHERE id=$1) AS motion,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM motion_commands c WHERE motion_id=$1) AS commands,
    (SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM motion_status_transitions j WHERE motion_id=$1) AS journal,
    (SELECT to_jsonb(a) FROM motion_decision_aggregates a WHERE motion_id=$1) AS aggregate`, [f.motionId])).rows[0];
}
const fenceChanged = { kind: "operator", errorCode: "decision_fence_changed" };

for (const [outcome, status] of [["passed", "CLOSED_YES"], ["failed", "CLOSED_NO"], ["no_quorum", "CANCELLED_NO_QUORUM"]] as const) {
  test(`decision writer: actual verifier capability atomically stores ${outcome} and ${status} exactly once`, async () => {
    await fixture(async (f) => {
      if (outcome !== "passed") {
        Object.assign(f.crypto.tally, { outcome, tally_yes: "0.0000", tally_no: outcome === "failed" ? "3.5000" : "0.0000",
          leaf_count: outcome === "failed" ? 2 : 0, quorum_met: outcome !== "no_quorum" }); resign(f.crypto.tally);
      }
      const captured = await capture(f), handle = await verify(f, captured);
      const commands = (await stored(f)).commands;
      assert.deepEqual(await f.writer.commit(handle), { kind: "stored" });
      const after = await stored(f); assert.equal(after.motion.status, status); assert.deepEqual(after.commands, commands);
      assert.equal(after.aggregate.outcome, outcome); assert.equal(after.aggregate.sealed_at, f.crypto.tally.sealed_at);
      assert.equal(after.aggregate.decision_digest, f.crypto.tally.signed_decision.primitive);
      assert.equal(after.journal.length, 1); assert.equal(after.journal[0].actor_user_id, null);
      assert.equal(after.journal[0].previous_status, "SEAL_IN_PROGRESS"); assert.equal(after.journal[0].new_status, status);
      assert.deepEqual(await f.writer.commit(handle), { kind: "replay" }); assert.deepEqual(await stored(f), after);
      const rpcCount = f.crypto.requests.length;
      f.crypto.changeRpc(() => "0x" + "00".repeat(32));
      assert.deepEqual(await f.writer.capture(f.motionId), { kind: "already-finalized" });
      assert.equal(f.crypto.requests.length, rpcCount, "never reverify a finalized aggregate after a node reset");
    });
  });
}

test("decision writer: forged/cloned/cross-instance handles and raw verified:true never authorize writes", async () => {
  await fixture(async (f) => {
    const captured = await capture(f), handle = await verify(f, captured), before = await stored(f);
    const other = createDecisionFinalization(f.database.prisma, { verification: f.crypto.options });
    for (const fake of [null, { kind: "decision-write" }, { verified: true, ...f.crypto.tally }, structuredClone(handle), captured]) {
      assert.deepEqual(await f.writer.commit(fake), { kind: "operator", errorCode: "invalid_decision_write" });
    }
    assert.deepEqual(await other.commit(handle), { kind: "operator", errorCode: "invalid_decision_write" });
    for (const fake of [{ kind: "decision-capture" }, structuredClone(captured), handle]) {
      assert.deepEqual(await f.writer.verify(fake, f.crypto.tally), { kind: "operator", errorCode: "invalid_decision_capture" });
    }
    const inspected = f.writer.inspectCapture(captured); inspected.units[0]!.weight = "999.0000";
    assert.deepEqual(f.writer.inspectCapture(captured), f.crypto.context);
    assert.deepEqual(Object.keys(handle), ["kind"]); assert.deepEqual(Object.keys(captured), ["kind"]);
    assert.deepEqual(await stored(f), before);
  });
});

test("decision writer: verification/RPC holds no DB locks and caller mutations cannot replace captured evidence", async () => {
  await fixture(async (f) => {
    const captured = await capture(f), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    // A second private composition is necessary to bind its own fetch; it still
    // constructs the actual verifier, never a fake verifier/inspect authority.
    let checked = false;
    const writer = createDecisionFinalization(f.database.prisma, { verification: { ...f.crypto.options, fetch: async (url, init) => {
      if (!checked) {
        checked = true;
        const probe = await f.pool.connect();
        try {
          await probe.query("BEGIN");
          await probe.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE NOWAIT", [f.motionId]);
          await probe.query("SELECT id FROM motion_commands WHERE motion_id=$1 FOR UPDATE NOWAIT", [f.motionId]);
          entered.resolve(); await release.promise;
        } finally { await probe.query("ROLLBACK"); probe.release(); }
      }
      return f.crypto.send(url, init);
    } } });
    const result = await writer.capture(f.motionId); assert.ok(result.kind === "captured");
    const original = structuredClone(f.crypto.tally), run = writer.verify(result.handle, f.crypto.tally);
    await entered.promise;
    f.crypto.tally.sealed_at = "2026-10-28T10:01:00Z"; f.crypto.tally.leaf_count = 3;
    f.writer.inspectCapture(captured).units[0]!.weight = "999.0000";
    release.resolve(); const verified = await run; assert.ok(verified.kind === "verified");
    assert.deepEqual(await writer.commit(verified.handle), { kind: "stored" });
    const row = await f.database.prisma.motionDecisionAggregate.findUniqueOrThrow({ where: { motionId: f.motionId } });
    assert.equal(row.sealedAt, original.sealed_at); assert.equal(row.leafCount, BigInt(original.leaf_count));
  });
});

for (const fault of ["unknown-open", "missing-seal", "legacy-terminal"] as const) {
  test(`decision writer: ${fault} cannot fabricate capture or result`, async () => {
    await fixture(async (f) => {
      const before = await stored(f);
      assert.deepEqual(await f.writer.capture(f.motionId), { kind: "operator", errorCode: "decision_capture_refused" });
      assert.deepEqual(await stored(f), before); assert.equal(f.crypto.requests.length, 0);
    }, { confirm: fault !== "unknown-open", seal: fault !== "missing-seal", status: fault === "legacy-terminal" ? "CLOSED_YES" : "SEAL_IN_PROGRESS" });
  });
}

for (const change of ["status-aba", "native-microsecond", "command-microsecond", "open-requeue", "seal-requeue", "cancel-command", "operator-stop"] as const) {
  test(`decision writer: ${change} between capture and commit refuses a valid proof without writes`, async () => {
    await fixture(async (f) => {
      const captured = await capture(f), handle = await verify(f, captured);
      if (change === "status-aba") {
        await f.pool.query("UPDATE motions SET status='SEAL_FAILED' WHERE id=$1", [f.motionId]);
        await f.pool.query("UPDATE motions SET status='SEAL_IN_PROGRESS' WHERE id=$1", [f.motionId]);
      } else if (change === "native-microsecond") await f.pool.query("UPDATE motions SET updated_at=updated_at+interval '1 microsecond' WHERE id=$1", [f.motionId]);
      else if (change === "command-microsecond") await f.pool.query("UPDATE motion_commands SET next_attempt_at=next_attempt_at+interval '1 microsecond' WHERE id=$1", [f.sealId]);
      else if (change === "open-requeue" || change === "seal-requeue") await f.pool.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE id=$1", [change === "open-requeue" ? f.openId : f.sealId]);
      else if (change === "cancel-command") await f.database.prisma.motionCommand.create({ data: { id: randomUUID(), motionId: f.motionId, type: "CANCEL", createdAt: new Date() } });
      else await f.database.prisma.motionCancellationRequest.create({ data: { id: randomUUID(), motionId: f.motionId, expectedFence: "11".repeat(32), reasonCode: "voting_never_opened", actorUid: 1000, actorGid: 1000, route: "remote" } });
      const before = await stored(f); assert.deepEqual(await f.writer.commit(handle), fenceChanged); assert.deepEqual(await stored(f), before);
    });
  });
}

test("decision writer: concurrent verified finalizers yield one result/journal and one read-only replay", async () => {
  await fixture(async (f) => {
    const a = await capture(f), b = await capture(f), first = await verify(f, a), second = await verify(f, b);
    assert.deepEqual((await Promise.all([f.writer.commit(first), f.writer.commit(second)])).map((r) => r.kind).sort(), ["replay", "stored"]);
    assert.equal((await stored(f)).journal.length, 1); assert.equal(await f.database.prisma.motionDecisionAggregate.count(), 1);
  });
});

for (const difference of ["sealed-at", "leaf-count", "signed-result"] as const) {
  test(`decision writer: independently valid ${difference} conflict never overwrites the first aggregate`, async () => {
    await fixture(async (f) => {
      const a = await capture(f), b = await capture(f), first = await verify(f, a);
      if (difference === "sealed-at") f.crypto.tally.sealed_at = "2026-10-28T10:00:00.123457Z";
      else if (difference === "leaf-count") f.crypto.tally.leaf_count = 3;
      else { f.crypto.tally.tally_yes = "2.4000"; f.crypto.tally.tally_no = "1.1000"; resign(f.crypto.tally); }
      const second = await verify(f, b);
      assert.deepEqual(await f.writer.commit(first), { kind: "stored" }); const before = await stored(f);
      assert.deepEqual(await f.writer.commit(second), { kind: "operator", errorCode: "decision_result_conflict" });
      assert.deepEqual(await stored(f), before);
    });
  });
}

test("decision writer: failed verification never mints write authority or promotes a SEAL acknowledgement", async () => {
  await fixture(async (f) => {
    const captured = await capture(f), before = await stored(f);
    f.crypto.tally.tally_yes = "2.4000";
    const result = await f.writer.verify(captured, f.crypto.tally); assert.equal(result.kind, "operator");
    assert.deepEqual(await f.writer.commit(result), { kind: "operator", errorCode: "invalid_decision_write" });
    assert.deepEqual(await stored(f), before); assert.equal(f.crypto.requests.length, 0);
  });
});

test("decision writer: later verified block observation is a read-only replay retaining the first proof block", async () => {
  await fixture(async (f) => {
    const a = await capture(f), b = await capture(f), first = await verify(f, a);
    f.crypto.changeRpc((request, value) => request.method === "eth_getBlockByNumber"
      ? { ...testBlock, number: "0x2b", hash: "0x" + "88".repeat(32) } : value);
    const second = await verify(f, b);
    assert.deepEqual(await f.writer.commit(first), { kind: "stored" }); const before = await stored(f);
    assert.deepEqual(await f.writer.commit(second), { kind: "replay" }); assert.deepEqual(await stored(f), before);
    assert.equal(before.aggregate.block_number, testBlock.number);
  });
});

test("decision writer: changed trusted contract is a conflict, not a metadata-only replay", async () => {
  await fixture(async (f) => {
    const first = await verify(f, await capture(f));
    const other = createDecisionFinalization(f.database.prisma, { verification: { ...f.crypto.options,
      trusted: { ...f.crypto.options.trusted, contractAddress: testWriter } } });
    const captured = await other.capture(f.motionId); assert.ok(captured.kind === "captured");
    const proof = await other.verify(captured.handle, f.crypto.tally); assert.ok(proof.kind === "verified");
    assert.deepEqual(await f.writer.commit(first), { kind: "stored" }); const before = await stored(f);
    assert.deepEqual(await other.commit(proof.handle), { kind: "operator", errorCode: "decision_result_conflict" });
    assert.deepEqual(await stored(f), before);
  });
});

test("decision writer: pending Fuji finality cannot mint a writer or change acknowledged Core state", async () => {
  await fixture(async (f) => {
    const writer = createDecisionFinalization(f.database.prisma, { verification: { ...f.crypto.options,
      trusted: { ...f.crypto.options.trusted, chainId: 43113, fujiAcknowledgementsFinalized: false },
      fetch: async (url, init) => {
        const request = JSON.parse(String(init?.body));
        if (request.method === "eth_chainId") return Response.json({ jsonrpc: "2.0", id: request.id, result: "0xa869" });
        if (request.method === "eth_call" && request.params[0].data !== "0x453a2abc") return Response.json({ jsonrpc: "2.0", id: request.id, result: "0x" + "00".repeat(32) });
        return f.crypto.send(url, init);
      } } });
    const captured = await writer.capture(f.motionId); assert.ok(captured.kind === "captured"); const before = await stored(f);
    const result = await writer.verify(captured.handle, f.crypto.tally);
    assert.deepEqual(result, { kind: "pending", errorCode: "anchor_not_final_yet" });
    assert.deepEqual(await writer.commit(result), { kind: "operator", errorCode: "invalid_decision_write" });
    assert.deepEqual(await stored(f), before);
  });
});

test("decision writer: journal failure rolls back aggregate/status and retains acknowledged SEAL; retry is safe", async () => {
  await fixture(async (f) => {
    const handle = await verify(f, await capture(f)), before = await stored(f);
    await f.pool.query("ALTER TABLE motion_status_transitions ADD CONSTRAINT synthetic_writer_journal_failure CHECK (false) NOT VALID");
    try { await assert.rejects(f.writer.commit(handle), (e) => getPostgresErrorCode(e) === "23514"); }
    finally { await f.pool.query("ALTER TABLE motion_status_transitions DROP CONSTRAINT synthetic_writer_journal_failure"); }
    assert.deepEqual(await stored(f), before); assert.deepEqual(await f.writer.commit(handle), { kind: "stored" });
  });
});

async function waitForLock(pool: Pool, blocker: PoolClient) {
  const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  for (let i = 0; i < 100; i++) {
    if ((await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting", [pid])).rows[0].waiting) return;
    await delay(10);
  }
  throw new Error("Expected actual decision lock wait");
}

test("decision writer: command wait rechecks a committed requeue, not its pre-wait state", async () => {
  await fixture(async (f) => {
    const handle = await verify(f, await capture(f)), blocker = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motion_commands WHERE id=$1 FOR UPDATE", [f.sealId]);
      const run = f.writer.commit(handle); await waitForLock(f.pool, blocker);
      await blocker.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE id=$1", [f.sealId]);
      await blocker.query("COMMIT"); assert.deepEqual(await run, fenceChanged);
      assert.equal(await f.database.prisma.motionDecisionAggregate.count(), 0);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  });
});

test("decision writer: bounded lock timeout rolls back without result/status/receipt changes", async () => {
  await fixture(async (f) => {
    const writer = createDecisionFinalization(f.database.prisma, { verification: f.crypto.options,
      lifecycleTimeouts: { lockTimeoutMs: 40, statementTimeoutMs: 150 } });
    const captured = await writer.capture(f.motionId); assert.ok(captured.kind === "captured");
    const proof = await writer.verify(captured.handle, f.crypto.tally); assert.ok(proof.kind === "verified");
    const before = await stored(f), blocker = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [f.motionId]);
      await assert.rejects(writer.commit(proof.handle), UserLifecycleTimeoutError);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    assert.deepEqual(await stored(f), before);
  });
});

test("decision writer: padded provider decimals survive verify/store/replay without normalization",async()=>{
 await fixture(async f=>{
  Object.assign(f.crypto.tally,{tally_yes:"02.5000",tally_no:"01.0000",threshold:"00.5000",quorum_threshold:"000.5000"});
  resign(f.crypto.tally); const captured=await capture(f), handle=await verify(f,captured);
  assert.deepEqual(await f.writer.commit(handle),{kind:"stored"});
  const row=(await stored(f)).aggregate;
  assert.equal(row.tally_yes,"02.5000");assert.equal(row.passing_threshold,"00.5000");assert.equal(row.quorum_threshold,"000.5000");
  assert.deepEqual(await f.writer.commit(handle),{kind:"replay"});
  f.crypto.tally.tally_yes="2.5000";resign(f.crypto.tally);
  const changed=await verify(f,captured);
  assert.deepEqual(await f.writer.commit(changed),{kind:"operator",errorCode:"decision_result_conflict"});
 });
});

test("decision writer: capture rechecks OPEN requeue committed during its command-lock wait",async()=>{
 await fixture(async f=>{
  const blocker=await f.pool.connect();
  try {
   await blocker.query("BEGIN");await blocker.query("SELECT id FROM motion_commands WHERE id=$1 FOR UPDATE",[f.openId]);
   const run=f.writer.capture(f.motionId);await waitForLock(f.pool,blocker);
   await blocker.query("UPDATE motion_commands SET status='pending',completed_at=NULL WHERE id=$1",[f.openId]);
   await blocker.query("COMMIT");const before=await stored(f);
   assert.deepEqual(await run,{kind:"operator",errorCode:"decision_capture_refused"});
   assert.deepEqual(await stored(f),before);assert.equal(f.crypto.requests.length,0);
  } finally {await blocker.query("ROLLBACK");blocker.release();}
 });
});

test("decision writer: stored-result terminal mismatch refuses capture and replay without writes",async()=>{
 await fixture(async f=>{
  const handle=await verify(f,await capture(f));assert.deepEqual(await f.writer.commit(handle),{kind:"stored"});
  await f.pool.query("UPDATE motions SET status='SEAL_FAILED' WHERE id=$1",[f.motionId]);
  const before=await stored(f),calls=f.crypto.requests.length;
  assert.deepEqual(await f.writer.capture(f.motionId),{kind:"operator",errorCode:"decision_terminal_mismatch"});
  assert.deepEqual(await f.writer.commit(handle),{kind:"operator",errorCode:"decision_terminal_mismatch"});
  assert.deepEqual(await stored(f),before);assert.equal(f.crypto.requests.length,calls);
 });
});

test("decision writer: restarted composition recognizes a stored result without re-verifying a reset chain",async()=>{
 await fixture(async f=>{
  const handle=await verify(f,await capture(f));await f.writer.commit(handle);const before=await stored(f);
  let calls=0;const restarted=createDecisionFinalization(f.database.prisma,{verification:{...f.crypto.options,fetch:async()=>{calls++;throw new Error("Synthetic reset");}}});
  assert.deepEqual(await restarted.capture(f.motionId),{kind:"already-finalized"});
  assert.deepEqual(await restarted.commit(handle),{kind:"operator",errorCode:"invalid_decision_write"});
  assert.equal(calls,0);assert.deepEqual(await stored(f),before);
 });
});

const transportKey=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
const transportPrivateKey=Buffer.from(transportKey.privateKey.export({type:"pkcs8",format:"pem"})).toString("base64");
function flow(f:Fixture,send:typeof fetch,verification=f.crypto.options) {
 return createDecisionResultFlow(f.database.prisma,{tally:{baseUrl:"http://synthetic-vms.invalid",privateKeyBase64:transportPrivateKey,requestTimeoutMs:1000,fetch:send},finalization:{verification}});
}
async function checkRead(f:Fixture,url:Parameters<typeof fetch>[0],init?:RequestInit){
 assert.equal(String(url),`http://synthetic-vms.invalid/motions/${f.motionId}/tally`);
 assert.equal(init?.method,"GET");assert.equal(init?.body,undefined);assert.equal(init?.redirect,"error");assert.equal(init?.cache,"no-store");
 const token=new Headers(init?.headers).get("authorization")!.slice(7);
 const result=await jwtVerify(token,transportKey.publicKey,{issuer:"core",audience:"open-seal",algorithms:["ES256"]});
 assert.equal(result.protectedHeader.typ,"voting-service+jwt");assert.equal(result.payload.sub,"core");
}

test("result flow: real authenticated tally GET then verifier and atomic write, without locks across HTTP",async()=>{
 await fixture(async f=>{
  let calls=0;const service=flow(f,async(url,init)=>{
   calls++;await checkRead(f,url,init);const probe=await f.pool.connect();
   try {await probe.query("BEGIN");await probe.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE NOWAIT",[f.motionId]);await probe.query("SELECT id FROM motion_commands WHERE motion_id=$1 FOR UPDATE NOWAIT",[f.motionId]);}
   finally {await probe.query("ROLLBACK");probe.release();}
   return Response.json(f.crypto.tally);
  });
  assert.deepEqual(await service.runOnce(f.motionId),{kind:"stored"});const after=await stored(f);assert.equal(after.motion.status,"CLOSED_YES");assert.equal(after.journal.length,1);
  const rpc=f.crypto.requests.length;assert.deepEqual(await service.runOnce(f.motionId),{kind:"already-finalized"});assert.equal(calls,1);assert.equal(f.crypto.requests.length,rpc);assert.deepEqual(await stored(f),after);
 });
});
for(const status of [401,409,500])test(`result flow: tally ${status} never verifies, writes or retries`,async()=>{
 await fixture(async f=>{let calls=0;const before=await stored(f);const service=flow(f,async()=>{calls++;return Response.json({detail:status===409?"motion is not sealed":"synthetic private upstream detail"},{status});});
 const result=await service.runOnce(f.motionId);assert.equal(result.kind,status===409?"rejected":"operator");assert.equal(calls,1);assert.equal(f.crypto.requests.length,0);assert.deepEqual(await stored(f),before);assert.ok(!JSON.stringify(result).includes("synthetic private"));});
});
test("result flow: syntactically parsed but tampered tally has no write authority",async()=>{
 await fixture(async f=>{const before=await stored(f);const service=flow(f,async()=>Response.json({...f.crypto.tally,tally_yes:"2.4000"}));assert.equal((await service.runOnce(f.motionId)).kind,"operator");assert.equal(f.crypto.requests.length,0);assert.deepEqual(await stored(f),before);});
});
test("result flow: stop intent arriving during HTTP prevents finalization without a second GET",async()=>{
 await fixture(async f=>{let calls=0;const service=flow(f,async()=>{calls++;await f.pool.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'cancel',clock_timestamp())",[randomUUID(),f.motionId]);return Response.json(f.crypto.tally);});
 assert.deepEqual(await service.runOnce(f.motionId),fenceChanged);assert.equal(calls,1);const after=await stored(f);assert.equal(after.aggregate,null);assert.equal(after.motion.status,"SEAL_IN_PROGRESS");assert.equal(after.journal,null);});
});
test("result flow: failed journal rolls back result and propagates, never retries HTTP",async()=>{
 await fixture(async f=>{let calls=0;const service=flow(f,async()=>{calls++;return Response.json(f.crypto.tally);});const before=await stored(f);
 await f.pool.query("ALTER TABLE motion_status_transitions ADD CONSTRAINT synthetic_flow_fault CHECK(false) NOT VALID");
 try {await assert.rejects(service.runOnce(f.motionId),e=>getPostgresErrorCode(e)==="23514");}finally{await f.pool.query("ALTER TABLE motion_status_transitions DROP CONSTRAINT synthetic_flow_fault");}
 assert.equal(calls,1);assert.deepEqual(await stored(f),before);});
});
test("result flow: concurrent complete reads store once and replay without another journal",async()=>{
 await fixture(async f=>{let calls=0;const ready=Promise.withResolvers<void>();const service=flow(f,async()=>{calls++;if(calls===2)ready.resolve();await ready.promise;return Response.json(f.crypto.tally);});
 assert.deepEqual((await Promise.all([service.runOnce(f.motionId),service.runOnce(f.motionId)])).map(x=>x.kind).sort(),["replay","stored"]);assert.equal(calls,2);assert.equal((await stored(f)).journal.length,1);});
});

test("result flow: pending Fuji proof after a valid tally cannot create an aggregate",async()=>{
 await fixture(async f=>{let reads=0;const before=await stored(f);
  const service=flow(f,async()=>{reads++;return Response.json(f.crypto.tally);},{...f.crypto.options,trusted:{...f.crypto.options.trusted,chainId:43113,fujiAcknowledgementsFinalized:false},fetch:async(url,init)=>{
   const request=JSON.parse(String(init?.body));
   if(request.method==="eth_chainId")return Response.json({jsonrpc:"2.0",id:request.id,result:"0xa869"});
   if(request.method==="eth_call"&&request.params[0].data!=="0x453a2abc")return Response.json({jsonrpc:"2.0",id:request.id,result:"0x"+"00".repeat(32)});
   return f.crypto.send(url,init);
  }});
  assert.deepEqual(await service.runOnce(f.motionId),{kind:"pending",errorCode:"anchor_not_final_yet"});assert.equal(reads,1);assert.deepEqual(await stored(f),before);
 });
});

function scheduledResults(f:Fixture,send:typeof fetch,overrides:Partial<Parameters<typeof createScheduledResultService>[1]>={}) {
 return createScheduledResultService(f.database.prisma,{enabled:true,pageSize:1,stopTimeoutMs:20,logger:{info(){},error(){}},flow:{tally:{baseUrl:"http://synthetic-vms.invalid",privateKeyBase64:transportPrivateKey,requestTimeoutMs:1000,fetch:send},finalization:{verification:f.crypto.options}},...overrides});
}
test("scheduled results: disabled default has no discovery/HTTP and manual passes finalize exactly once",async()=>{
 await fixture(async f=>{let calls=0;const send=async()=>{calls++;return Response.json(f.crypto.tally);};
 const disabled=scheduledResults(f,send,{enabled:undefined});assert.equal((await disabled.runOnce()).scanned,0);assert.equal(calls,0);
 const service=scheduledResults(f,send);const first=service.runOnce();assert.equal(service.runOnce(),first);assert.equal((await first).stored,1);assert.equal((await service.runOnce()).scanned,0);assert.equal(calls,1);assert.equal(await service.stop(),"drained");assert.equal((await service.runOnce()).scanned,0);});
});

test("scheduled results: rate-limits proof diagnostics while every pass retries and recovery stores once", async () => {
  await fixture(async (f) => {
    const before = await stored(f);
    let now = 0, reads = 0, proofAttempts = 0;
    let phase: "unavailable" | "pending" | "ready" = "unavailable";
    const logs: Array<{ fields: object; message: string }> = [];
    const errors: object[] = [];
    f.crypto.changeRpc((request, result) => {
      if (request.method === "eth_chainId") return "0xa869";
      if (phase === "pending" && request.method === "eth_call"
        && (request.params[0] as { data: string }).data !== "0x453a2abc") return "0x" + "00".repeat(32);
      return result;
    });
    const service = createScheduledResultService(f.database.prisma, {
      enabled: true,
      pageSize: 2,
      stopTimeoutMs: 20,
      monotonicNow: () => now,
      logger: {
        info(fields, message) {
          logs.push({ fields, message });
          if (logs.length === 1) throw new Error("Synthetic logger failure");
        },
        error(fields) { errors.push(fields); },
      },
      flow: {
        tally: {
          baseUrl: "http://synthetic-vms.invalid",
          privateKeyBase64: transportPrivateKey,
          requestTimeoutMs: 1000,
          fetch: async () => { reads++; return Response.json(f.crypto.tally); },
        },
        finalization: {
          verification: {
            ...f.crypto.options,
            trusted: { ...f.crypto.options.trusted, chainId: 43113 },
            fetch: async (url, init) => {
              if (JSON.parse(String(init?.body)).method === "eth_chainId") proofAttempts++;
              if (phase === "unavailable") throw new Error("Synthetic private upstream detail");
              return f.crypto.send(url, init);
            },
          },
        },
      },
    });
    const expectedLog = (errorCode: string) => ({
      fields: { motionId: f.motionId, errorCode },
      message: "Result verification will be retried",
    });
    const unavailable = expectedLog("decision_rpc_unavailable");
    const pending = expectedLog("anchor_not_final_yet");
    try {
      assert.equal((await service.runOnce()).unavailable, 1);
      assert.equal((await service.runOnce()).unavailable, 1);
      phase = "pending";
      assert.equal((await service.runOnce()).pending, 1);
      now = 59_999;
      assert.equal((await service.runOnce()).pending, 1);
      assert.deepEqual(logs, [unavailable, pending]);
      now = 60_000;
      assert.equal((await service.runOnce()).pending, 1);
      phase = "unavailable";
      assert.equal((await service.runOnce()).unavailable, 1);
      assert.deepEqual(logs, [unavailable, pending, pending, unavailable]);
      assert.deepEqual(errors, []);
      assert.deepEqual(await stored(f), before);
      assert.equal(reads, 6);
      assert.equal(proofAttempts, 6);

      phase = "ready";
      assert.equal((await service.runOnce()).stored, 1);
      const after = await stored(f);
      assert.equal(after.aggregate.outcome, "passed");
      assert.deepEqual(after.commands, before.commands);
      assert.equal(after.motion.status, "CLOSED_YES");
      assert.equal(after.journal.length, 1);
      assert.equal((await service.runOnce()).scanned, 0);
      assert.deepEqual(await stored(f), after);
      assert.equal(reads, 7);
      assert.equal(proofAttempts, 7);
    } finally {
      await service.stop();
    }
  });
});

test("scheduled results: stop during HTTP times out honestly then prevents verification and commit",async()=>{
 await fixture(async f=>{let calls=0;const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();const before=await stored(f);
 const service=scheduledResults(f,async()=>{calls++;entered.resolve();await release.promise;return Response.json(f.crypto.tally);});
 const running=service.runOnce();await entered.promise;assert.equal(await service.stop(),"timed-out");release.resolve();const summary=await running;assert.equal(summary.stopped,1);assert.equal(summary.stored,0);assert.equal(f.crypto.requests.length,0);assert.deepEqual(await stored(f),before);assert.equal(calls,1);assert.equal((await service.runOnce()).scanned,0);
 });
});
test("scheduled results: stop during chain proof prevents commit even after a valid late proof",async()=>{
 await fixture(async f=>{const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let paused=false;
 const service = scheduledResults(f, async () => Response.json(f.crypto.tally), {
   flow: {
     tally: { baseUrl: "http://synthetic-vms.invalid", privateKeyBase64: transportPrivateKey,
       requestTimeoutMs: 1000, fetch: async () => Response.json(f.crypto.tally) },
     finalization: { verification: { ...f.crypto.options, fetch: async (url, init) => {
       if (!paused) { paused = true; entered.resolve(); await release.promise; }
       return f.crypto.send(url, init);
     } } },
   },
 });
 const before=await stored(f),running=service.runOnce();await entered.promise;assert.equal(await service.stop(),"timed-out");release.resolve();assert.equal((await running).stopped,1);assert.deepEqual(await stored(f),before);
 });
});
test("scheduled results: exact full page wraps and revisits read-only pending work without automatic retry",async()=>{
 await fixture(async f=>{let calls=0;const service=scheduledResults(f,async()=>{calls++;return Response.json({detail:"motion is not sealed"},{status:409});});
 assert.equal((await service.runOnce()).rejected,1);assert.equal(calls,1);assert.equal((await service.runOnce()).scanned,0);assert.equal((await service.runOnce()).rejected,1);assert.equal(calls,2);assert.equal((await stored(f)).aggregate,null);await service.stop();
 });
});

test("scheduled results: stop does not misreport an already-admitted DB commit as cancelled",async()=>{
 await fixture(async f=>{
  await f.pool.query(`CREATE FUNCTION synthetic_commit_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(731031); RETURN NEW; END $$;
    CREATE TRIGGER synthetic_commit_wait BEFORE INSERT ON motion_decision_aggregates FOR EACH ROW EXECUTE FUNCTION synthetic_commit_wait()`);
  const blocker=await f.pool.connect();let calls=0;
  const service=scheduledResults(f,async()=>{calls++;return Response.json(f.crypto.tally);});
  try {
   await blocker.query("SELECT pg_advisory_lock(731031)");
   const running=service.runOnce();await waitForLock(f.pool,blocker);
   assert.equal(await service.stop(),"timed-out");
   await blocker.query("SELECT pg_advisory_unlock(731031)");
   const result=await running;assert.equal(result.stored,1);assert.equal(result.stopped,0);
   assert.equal((await stored(f)).motion.status,"CLOSED_YES");assert.equal(calls,1);assert.equal((await service.runOnce()).scanned,0);
  }finally{await blocker.query("SELECT pg_advisory_unlock_all()");blocker.release();}
 });
});

for(const stage of ["discovery","capture"] as const)test(`scheduled results: stop during ${stage} prevents any tally read`,async()=>{
 await fixture(async f=>{let calls=0;const before=await stored(f),blocker=await f.pool.connect();
  const service=scheduledResults(f,async()=>{calls++;return Response.json(f.crypto.tally);});
  try{
   await blocker.query("BEGIN");
   if(stage==="discovery")await blocker.query("LOCK TABLE motions IN ACCESS EXCLUSIVE MODE");
   else await blocker.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE",[f.motionId]);
   const running=service.runOnce();await waitForLock(f.pool,blocker);assert.equal(await service.stop(),"timed-out");
   await blocker.query("COMMIT");const summary=await running;
   assert.equal(summary.stored,0);assert.equal(summary.scanned,stage==="discovery"?0:1);assert.equal(calls,0);assert.equal(f.crypto.requests.length,0);assert.deepEqual(await stored(f),before);
  }finally{await blocker.query("ROLLBACK");blocker.release();}
 });
});

test("scheduled results: an aggregate stuck in finalizing is reported as operator work, never silently filtered out",async()=>{
 await fixture(async f=>{let calls=0;const send=async()=>{calls++;return Response.json(f.crypto.tally);};
 const first=scheduledResults(f,send);assert.equal((await first.runOnce()).stored,1);await first.stop();
 await f.pool.query("UPDATE motions SET status='SEAL_IN_PROGRESS' WHERE id=$1",[f.motionId]);
 const before=await stored(f),rpc=f.crypto.requests.length;
 const restarted=scheduledResults(f,send);const result=await restarted.runOnce();
 assert.equal(result.operator,1);assert.equal(calls,1);assert.equal(f.crypto.requests.length,rpc);assert.deepEqual(await stored(f),before);await restarted.stop();
 });
});

for (const failure of ["upstream", "not-sealed", "signer", "commit"] as const) {
  for (const loggerThrows of [false, true]) {
    test(`scheduled results: safe per-motion ${failure} diagnostics; logger throws=${loggerThrows}`, async () => {
      await fixture(async (f) => {
        const logs: Array<{ fields: object; message: string }> = [];
        const sensitive = "synthetic-private-provider-or-db-detail";
        if (failure === "signer") {
          f.crypto.tally.signed_decision.signature = signDigest(
            f.crypto.tally.signed_decision.primitive, Buffer.from("00".repeat(31) + "02", "hex"));
        }
        if (failure === "commit") {
          await f.pool.query(`CREATE FUNCTION synthetic_commit_failure() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'synthetic-private-provider-or-db-detail'; END $$;
            CREATE TRIGGER synthetic_commit_failure BEFORE INSERT ON motion_decision_aggregates
            FOR EACH ROW EXECUTE FUNCTION synthetic_commit_failure()`);
        }
        const before = await stored(f);
        let calls = 0;
        const service = scheduledResults(f, async () => {
          calls++;
          if (failure === "upstream") return new Response(sensitive, { status: 500 });
          if (failure === "not-sealed") return Response.json({ detail: "motion is not sealed" }, { status: 409 });
          return Response.json(f.crypto.tally);
        }, { logger: { info() {}, error(fields, message) {
          logs.push({ fields, message });
          if (loggerThrows) throw new Error(sensitive);
        } } });
        const counter = failure === "commit" ? "failed" : failure === "not-sealed" ? "rejected" : "operator";
        const errorCode = failure === "commit" ? "result_pass_failed"
          : failure === "not-sealed" ? "motion_not_sealed"
          : failure === "signer" ? "decision_signature_mismatch" : "tally_upstream_failure";
        const first = await service.runOnce();
        assert.equal(first.scanned, 1); assert.equal(first[counter], 1);
        assert.equal(first.failed, failure === "commit" ? 1 : 0);
        assert.equal(first.stored, 0); assert.equal(calls, 1);
        assert.deepEqual(logs, [{ fields: { motionId: f.motionId, errorCode }, message: "Result pass requires operator review" }]);
        assert.doesNotMatch(JSON.stringify(logs), /synthetic-private|primitive|Bearer/u);
        assert.deepEqual(await stored(f), before, "diagnostics never mutate durable state");
        assert.equal((await service.runOnce()).scanned, 0, "full page wraps before another attempt");
        assert.equal((await service.runOnce())[counter], 1, "logger failure does not stop later manual work");
        assert.equal(calls, 2); assert.equal(logs.length, 2);
        assert.deepEqual(await stored(f), before);
        assert.equal(await service.stop(), "drained");
      });
    });
  }
}

test("decision writer: replay leaves the complete motion row and its native version unchanged", async () => {
  await fixture(async (f) => {
    const handle = await verify(f, await capture(f));
    assert.deepEqual(await f.writer.commit(handle), { kind: "stored" });
    const snapshot = () => f.pool.query(
      "SELECT to_jsonb(m) AS row, xmin::text AS version FROM motions m WHERE id=$1", [f.motionId]);
    const before = (await snapshot()).rows[0], evidence = await stored(f);
    assert.ok(before.row.updated_at, "include the native timestamp, without JS date rounding");
    assert.deepEqual(await f.writer.commit(handle), { kind: "replay" });
    assert.deepEqual((await snapshot()).rows[0], before,
      "even a same-value UPDATE creates a new row version and violates read-only replay");
    assert.deepEqual(await stored(f), evidence, "commands, aggregate and journal are also unchanged");
  });
});

test("decision result flow: a CANCEL already present at capture refuses before tally or proof I/O", async () => {
  await fixture(async (f) => {
    await f.database.prisma.motionCommand.create({ data: {
      id: randomUUID(), motionId: f.motionId, type: "CANCEL", createdAt: new Date(),
    } });
    const before = await stored(f);
    let tallyReads = 0;
    const flow = createDecisionResultFlow(f.database.prisma, {
      tally: { baseUrl: "http://synthetic-vms.invalid", privateKeyBase64: transportPrivateKey,
        requestTimeoutMs: 1000, fetch: async () => { tallyReads++; return Response.json(f.crypto.tally); } },
      finalization: { verification: f.crypto.options },
    });
    assert.deepEqual(await flow.runOnce(f.motionId), { kind: "operator", errorCode: "decision_capture_refused" });
    assert.equal(tallyReads, 0); assert.equal(f.crypto.requests.length, 0);
    assert.deepEqual(await stored(f), before);
  });
});

for (const stage of ["capture", "commit"] as const) {
  test(`decision writer: ${stage} keeps motion-first order against a concurrent command writer`, async () => {
    await fixture(async (f) => {
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      let pauseNextLock = false;
      // Test-only scheduling around real Prisma statements/transactions. Never
      // replace SQL, transaction isolation, locks or production writer behavior.
      const prisma = new Proxy(f.database.prisma, {
        get(target, name, receiver) {
          if (name !== "$transaction") return Reflect.get(target, name, receiver);
          return (run: (tx: Prisma.TransactionClient) => Promise<unknown>,
            options: { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel }) =>
            target.$transaction((tx) => run(new Proxy(tx, {
              get(transaction, method, txReceiver) {
                if (method !== "$queryRaw") return Reflect.get(transaction, method, txReceiver);
                return async (strings: TemplateStringsArray, ...values: unknown[]) => {
                  const result = await transaction.$queryRaw(strings, ...values);
                  if (pauseNextLock && /SELECT id FROM (motions|motion_commands).*FOR UPDATE/su.test(strings.join("?"))) {
                    pauseNextLock = false;
                    entered.resolve(); await release.promise;
                  }
                  return result;
                };
              },
            })), options);
        },
      }) as PrismaClient;
      const writer = createDecisionFinalization(prisma, { verification: f.crypto.options });
      const captured = await writer.capture(f.motionId); assert.ok(captured.kind === "captured");
      const proof = await writer.verify(captured.handle, f.crypto.tally); assert.ok(proof.kind === "verified");
      const before = await stored(f), competitor = await f.pool.connect();
      let results: PromiseSettledResult<unknown>[] | undefined;
      try {
        await competitor.query("BEGIN");
        await competitor.query("SET LOCAL statement_timeout='5s'");
        const pid = (await competitor.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
        pauseNextLock = true;
        const running = stage === "capture" ? writer.capture(f.motionId) : writer.commit(proof.handle);
        // Attach rejection handlers before orchestrating either lock wait.
        const writerResult = Promise.allSettled([running]);
        await Promise.race([entered.promise, writerResult.then(() => {
          throw new Error("Writer completed before the first row-lock pause");
        })]);
        const competing = (async () => {
          try {
            await competitor.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [f.motionId]);
            await competitor.query("SELECT id FROM motion_commands WHERE motion_id=$1 ORDER BY id FOR UPDATE", [f.motionId]);
            await competitor.query("UPDATE motion_commands SET next_attempt_at=next_attempt_at WHERE id=$1", [f.sealId]);
            await competitor.query("COMMIT");
          } catch (error) { await competitor.query("ROLLBACK"); throw error; }
        })();
        const competingResult = Promise.allSettled([competing]);
        try {
          let waiting = false;
          for (let i = 0; i < 100; i++) {
            waiting = (await f.pool.query("SELECT cardinality(pg_blocking_pids($1))>0 AS waiting", [pid])).rows[0].waiting;
            if (waiting) break;
            await delay(10);
          }
          assert.equal(waiting, true, "the competing transaction must reach a real row-lock wait");
        } finally {
          release.resolve();
          results = [...await writerResult, ...await competingResult];
        }
        assert.deepEqual(results.map((result) => result.status), ["fulfilled", "fulfilled"],
          `motion-first writers must serialize; rejection codes: ${JSON.stringify(results.map(
            (result) => result.status === "rejected" ? getPostgresErrorCode(result.reason) : null))}`);
        const result = results[0]; assert.ok(result?.status === "fulfilled");
        assert.equal((result.value as { kind: string }).kind, stage === "capture" ? "captured" : "stored");
        if (stage === "capture") assert.deepEqual(await stored(f), before);
        else {
          const after = await stored(f);
          assert.equal(after.motion.status, "CLOSED_YES"); assert.equal(after.journal.length, 1);
          assert.deepEqual(after.commands, before.commands);
        }
      } finally {
        release.resolve(); await competitor.query("ROLLBACK"); competitor.release();
      }
    });
  });
}
