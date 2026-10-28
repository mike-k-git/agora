import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool } from "pg";
import { createScheduledCloseRepository } from "../../src/modules/motions/close-enqueue";
import { createMotionDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createSealDeliveryRepository } from "../../src/modules/motions/seal-delivery-repository";
import { createSealDeliveryService } from "../../src/modules/motions/seal-delivery";
import { createVmsSealClient } from "../../src/modules/motions/vms-seal-client";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

const hash = "ab".repeat(32);
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
type Options = Parameters<typeof createSealDeliveryService>[0];
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve };
}
async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>, count = 1) {
  const f = await setup(count);
  try { await run(f); } finally { await f.pool.end(); await f.database.disconnect(); }
}
async function setup(count: number) {
  const motionIds = Array.from({ length: count }, () => randomUUID()), organizationId = randomUUID(), userId = randomUUID(), unitId = randomUUID();
  const database = await createPublicationTestDatabase(async ({ prisma }) => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    await prisma.organization.create({ data: { id: organizationId, name: "Synthetic inactive SEAL pass" } });
    await prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await prisma.membership.create({ data: { id: randomUUID(), organizationId, unitId, userId, type: "OWNER" } });
    // Genuine historical pre-publication rows: no guard disabling or published
    // deadline changes. Not the new >=30-minute evaluated demonstration.
    for (const motionId of motionIds) await prisma.$executeRaw`
      INSERT INTO motions(id,organization_id,status,vote_type,passing_threshold,quorum_threshold,opens_at,closes_at)
      VALUES(${motionId}::uuid,${organizationId}::uuid,'PUBLISHED','OWNER_VOTING',0.5,0.5,
        clock_timestamp()-interval '1 hour',clock_timestamp()+interval '3 seconds')`;
  });
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  try {
    const opening = createMotionDeliveryRepository(database.prisma);
    for (const motionId of motionIds) {
      assert.equal(await createMotionsRepository(database.prisma).prepareScheduledOpen(motionId), "created");
      const [claim] = await opening.claimPending(1, 120); assert.ok(claim);
      assert.equal(await opening.beginDispatch(claim), true);
      assert.equal((await opening.applyResult(claim, { kind: "success", txHash: hash }, 1)).applied, true);
    }
    await pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT max(closes_at) FROM motions)-clock_timestamp()))+0.01)");
    const targets: Array<{ commandId: string; motionId: string }> = [];
    for (const motionId of motionIds) {
      const close = await createScheduledCloseRepository(database.prisma).prepareScheduledClose(motionId);
      assert.equal(close.kind, "created"); if (close.kind !== "created") throw new Error("No synthetic SEAL");
      targets.push({ commandId: close.commandId, motionId });
    }
    targets.sort((a, b) => a.commandId.localeCompare(b.commandId));
    const repository = createSealDeliveryRepository(database.prisma, { retryGapSeconds: 1 });
    const logs: object[] = [];
    const client = (send: typeof fetch, options: { now?: () => Date; requestTimeoutMs?: number } = {}) => createVmsSealClient({
      baseUrl: "http://vms:8000/", privateKeyBase64, requestTimeoutMs: 2000, fetch: send, ...options,
    });
    const service = (c: Options["client"], overrides: Partial<Options> = {}) => createSealDeliveryService({
      repository, client: c, logger: { info: (fields) => logs.push(fields), error: (fields) => logs.push(fields) },
      enabled: true, pageSize: 10, leaseSeconds: 120, minimumRemainingSeconds: 70, stopTimeoutMs: 100, ...overrides,
    });
    const snapshot = async (commandId = targets[0]!.commandId) => (await pool.query(`SELECT
      (SELECT to_jsonb(c) FROM motion_commands c WHERE id=$1) AS command,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM delivery_attempts a WHERE motion_command_id=$1) AS attempts`, [commandId])).rows[0];
    return { database, pool, targets, repository, client, service, snapshot, logs };
  } catch (error) { await pool.end(); await database.disconnect(); throw error; }
}

const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-seal");
const cases: Record<string, ["delivered" | "pending" | "blocked", string | null]> = {
  "200-replayed": ["delivered", null], "200-sealed": ["delivered", null],
  "401-invalid-token": ["blocked", "http_401"], "401-no-header": ["blocked", "http_401"],
  "404-unknown-motion": ["blocked", "http_404"], "409-chain-mismatch": ["blocked", "chain_commitment_mismatch"],
  "409-no-roster-commitment": ["blocked", "no_roster_commitment"], "409-not-open": ["blocked", "seal_reconcile"],
  "409-proof-row-mismatch": ["blocked", "proof_commitment_mismatch"], "409-roster-diverged": ["blocked", "roster_diverged_from_anchor"],
  "500-anchor-reverted": ["blocked", "http_500"], "500-ballot-weight-disagrees": ["blocked", "http_500"],
  "500-roster-weights-disagree": ["blocked", "http_500"], "503-anchoring-incomplete": ["pending", "anchoring_incomplete"],
  "503-chain-unavailable": ["pending", "chain_unavailable"], "503-insufficient-funds": ["pending", "anchor_insufficient_funds"],
  "503-lock": ["pending", "lock_unavailable"],
};
assert.deepEqual(readdirSync(directory).filter((n) => n.endsWith(".json")).sort(), Object.keys(cases).map((n) => `${n}.json`).sort());

for (const [name, [status, code]] of Object.entries(cases)) test(`SEAL composed pass persists actual fixture ${name} without finalizing`, async () => {
  await fixture(async (f) => {
    const provider = JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8"));
    assert.equal(provider.case, name); assert.equal(provider.response.status, Number(name.slice(0, 3)));
    const body = status === "delivered" ? { tx_hash: hash } : provider.response.body;
    let calls = 0;
    const client = f.client(async (url, init) => {
      calls++; assert.equal(String(url), `http://vms:8000/motions/${f.targets[0]!.motionId}/seal`);
      assert.equal(init?.method, "POST"); assert.equal(init?.body, undefined);
      assert.match(new Headers(init?.headers).get("authorization") ?? "", /^Bearer /u);
      return Response.json(body, { status: provider.response.status });
    });
    const summary = await f.service(client).runOnce(); assert.equal(calls, 1); assert.equal(summary.claimed, 1);
    assert.equal(summary.acknowledged, status === "delivered" ? 1 : 0);
    assert.equal(summary.retryScheduled, status === "pending" ? 1 : 0); assert.equal(summary.held, status === "blocked" ? 1 : 0);
    const stored = await f.snapshot();
    assert.equal(stored.command.status, status); assert.equal(stored.command.last_error_code, code);
    assert.equal(stored.command.provider_tx_hash, status === "delivered" ? hash : null);
    assert.equal(stored.command.first_confirmed_at, null); assert.equal(stored.command.lease_token, null);
    assert.equal(stored.attempts[0].state, status === "pending" ? "unresolved" : "responded");
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.targets[0]!.motionId } })).status, "SEAL_IN_PROGRESS");
    assert.equal(await f.database.prisma.motionCommand.count({ where: { type: "CANCEL" } }), 0);
    for (const secret of [hash, f.targets[0]!.commandId, f.targets[0]!.motionId, stored.attempts[0].id]) assert.equal(JSON.stringify(f.logs).includes(secret), false);
  });
});

test("SEAL composed pass progresses beyond busy and invalid earlier candidates without batch leases", async () => {
  await fixture(async (f) => {
    const [busy, invalid, valid] = f.targets; assert.ok(busy && invalid && valid);
    const open = await f.database.prisma.motionCommand.findFirstOrThrow({ where: { motionId: invalid.motionId, type: "OPEN" } });
    await createMotionDeliveryRepository(f.database.prisma).requeueTerminal(open.id);
    const blocker = await f.pool.connect(); let calls = 0;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [busy.motionId]);
      const service = f.service(f.client(async () => { calls++; return Response.json({ tx_hash: hash }); }), { pageSize: 2 });
      const first = await service.runOnce(); assert.equal(first.scanned, 2); assert.equal(first.claimed, 0);
      const second = await service.runOnce(); assert.equal(second.acknowledged, 1); assert.equal(calls, 1);
      assert.equal((await f.snapshot(valid.commandId)).command.status, "delivered");
      assert.equal((await f.snapshot(busy.commandId)).attempts, null); assert.equal((await f.snapshot(invalid.commandId)).attempts, null);
      await blocker.query("COMMIT");
      assert.equal((await service.runOnce()).acknowledged, 1); assert.equal(calls, 2);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  }, 3);
});

test("SEAL signing and HTTP execute without retained motion, command or attempt transaction locks", async () => {
  await fixture(async (f) => {
    async function unlocked() {
      const c = await f.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE NOWAIT", [f.targets[0]!.motionId]);
        await c.query("SELECT id FROM motion_commands WHERE motion_id=$1 ORDER BY id FOR UPDATE NOWAIT", [f.targets[0]!.motionId]);
        await c.query("SELECT id FROM delivery_attempts WHERE motion_command_id=$1 ORDER BY id FOR UPDATE NOWAIT", [f.targets[0]!.commandId]);
      } finally { await c.query("ROLLBACK"); c.release(); }
    }
    let checks = 0;
    const client = f.client(async () => { await unlocked(); checks++; return Response.json({ tx_hash: hash }); });
    const prepare = client.prepare; client.prepare = async (motionId) => { await unlocked(); checks++; return prepare(motionId); };
    assert.equal((await f.service(client).runOnce()).acknowledged, 1); assert.equal(checks, 2);
  });
});

for (const cause of ["deadline", "credential"] as const) test(`SEAL composed ${cause} failure after permission retains actual no-fetch phase`, async () => {
  await fixture(async (f) => {
    let now = Date.now(), calls = 0;
    const client = f.client(async () => { calls++; return Response.json({ tx_hash: hash }); }, { now: () => new Date(now), requestTimeoutMs: cause === "deadline" ? 100 : 2000 });
    const repository = { ...f.repository, async beginDispatch(...args: Parameters<typeof f.repository.beginDispatch>) {
      const granted = await f.repository.beginDispatch(...args);
      if (cause === "deadline") await delay(120); else now += 240000;
      return granted;
    } };
    assert.equal((await f.service(client, { repository }).runOnce()).localDelayed, 1); assert.equal(calls, 0);
    const stored = await f.snapshot(); assert.equal(stored.command.status, "pending");
    assert.equal(stored.command.last_error_code, cause === "deadline" ? "seal_deadline_reached" : "seal_credential_expired");
    assert.equal(stored.attempts[0].state, "dispatching"); assert.ok(stored.attempts[0].dispatch_started_at);
    assert.equal(stored.attempts[0].observed_at, null); assert.equal(stored.attempts[0].outcome, null);
  });
});

for (const phase of ["claimed", "dispatching"] as const) test(`SEAL composed shutdown retains actual ${phase} history before fetch`, async () => {
  await fixture(async (f) => {
    const entered = deferred<void>(), release = deferred<void>(); let calls = 0;
    const repository = { ...f.repository };
    if (phase === "claimed") repository.tryClaim = async (...args) => { const claim = await f.repository.tryClaim(...args); entered.resolve(); await release.promise; return claim; };
    else repository.beginDispatch = async (...args) => { const granted = await f.repository.beginDispatch(...args); entered.resolve(); await release.promise; return granted; };
    const service = f.service(f.client(async () => { calls++; return Response.json({ tx_hash: hash }); }), { repository });
    const running = service.runOnce(); await entered.promise; const stopping = service.stop(); release.resolve();
    assert.equal((await running).interruptedBeforeSend, 1); assert.equal(await stopping, "drained"); assert.equal(calls, 0);
    const stored = await f.snapshot(); assert.equal(stored.attempts[0].state, phase);
    assert.equal(stored.attempts[0].observed_at, null); assert.equal(stored.command.status, "pending");
    assert.ok(stored.command.lease_token); assert.equal(stored.command.last_error_code, null);
  });
});

test("SEAL stubbed lost acknowledgement retries the same durable command after restart-safe delay", async () => {
  await fixture(async (f) => {
    let providerHash: string | null = null, calls = 0;
    const send: typeof fetch = async () => {
      calls++;
      if (providerHash === null) { providerHash = hash; throw new Error("synthetic committed response lost"); }
      return Response.json({ tx_hash: providerHash });
    };
    assert.equal((await f.service(f.client(send)).runOnce()).retryScheduled, 1);
    const before = await f.snapshot(); assert.equal(before.command.last_error_code, "transport_failure");
    assert.equal(before.attempts[0].state, "unresolved"); assert.equal(calls, 1);
    assert.equal((await f.service(f.client(send)).runOnce()).claimed, 0); assert.equal(calls, 1);
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT next_attempt_at FROM motion_commands WHERE id=$1)-clock_timestamp()))+0.01)", [f.targets[0]!.commandId]);
    assert.equal((await f.service(f.client(send)).runOnce()).acknowledged, 1); assert.equal(calls, 2);
    const after = await f.snapshot(); assert.equal(after.command.id, before.command.id); assert.equal(after.command.attempt_count, 2);
    assert.equal(after.command.provider_tx_hash, providerHash);
    assert.deepEqual(after.attempts.find((a: { id: string }) => a.id === before.attempts[0].id), before.attempts[0]);
  });
});

test("SEAL composed receipt-write failure propagates with complete rollback, never transport retry", async () => {
  await fixture(async (f) => {
    await f.pool.query(`CREATE FUNCTION test_seal_pass_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.type='seal' AND NEW.provider_tx_hash IS NOT NULL THEN RAISE EXCEPTION 'synthetic persistence fault'; END IF;
      RETURN NEW; END $$; CREATE TRIGGER test_seal_pass_fault BEFORE UPDATE ON motion_commands FOR EACH ROW EXECUTE FUNCTION test_seal_pass_fault()`);
    let calls = 0;
    await assert.rejects(f.service(f.client(async () => { calls++; return Response.json({ tx_hash: hash }); })).runOnce());
    const stored = await f.snapshot(); assert.equal(calls, 1); assert.equal(stored.command.status, "pending");
    assert.equal(stored.command.provider_tx_hash, null); assert.equal(stored.command.last_error_code, null);
    assert.equal(stored.attempts[0].state, "dispatching"); assert.equal(stored.attempts[0].observed_at, null);
    assert.deepEqual(f.logs, [{ errorCode: "seal_delivery_pass_failed" }]);
  });
});

test("SEAL stop intent in permission-to-response gap preserves observation but refuses canonical acknowledgement", async () => {
  await fixture(async (f) => {
    let calls = 0;
    const client = f.client(async () => {
      calls++;
      await f.pool.query("INSERT INTO motion_commands(id,motion_id,type,created_at) VALUES($1,$2,'cancel',clock_timestamp())", [randomUUID(), f.targets[0]!.motionId]);
      return Response.json({ tx_hash: hash });
    });
    const summary = await f.service(client).runOnce(); assert.equal(calls, 1); assert.equal(summary.notApplied, 1); assert.equal(summary.acknowledged, 0);
    const stored = await f.snapshot(); assert.equal(stored.command.status, "pending"); assert.equal(stored.command.provider_tx_hash, null);
    assert.equal(stored.attempts[0].outcome, "delivered", "permission is not a remote reservation; retain only own evidence");
  });
});

test("SEAL composed late response cannot complete a newer generation after a competing lease invalidation", async () => {
  await fixture(async (f) => {
    const entered = deferred<void>(), response = deferred<Response>();
    const client = f.client(async () => { entered.resolve(); return response.promise; }, { requestTimeoutMs: 4000 });
    const running = f.service(client).runOnce(); await entered.promise;
    // Explicit competing-writer fence fixture, not a claim that the service's
    // 120-second lease expired naturally. Do not rewrite published deadlines or
    // initial attempt evidence; natural expiry/takeover is covered by #274/#275.
    await f.pool.query("UPDATE motion_commands SET lease_expires_at=clock_timestamp() WHERE id=$1", [f.targets[0]!.commandId]);
    await f.pool.query("SELECT pg_sleep(GREATEST(0,EXTRACT(EPOCH FROM (SELECT max(dispatch_started_at)+interval '1 second' FROM delivery_attempts WHERE motion_command_id=$1)-clock_timestamp()))+0.01)", [f.targets[0]!.commandId]);
    const second = await f.repository.tryClaim(f.targets[0]!, 120); assert.ok(second); assert.equal(second.attemptCount, 2);
    const before = await f.snapshot(); response.resolve(Response.json({ tx_hash: hash }));
    const summary = await running; assert.equal(summary.notApplied, 1); assert.equal(summary.acknowledged, 0);
    const after = await f.snapshot(); assert.deepEqual(after.command, before.command);
    assert.deepEqual(after.attempts.find((a: { id: string }) => a.id === second.leaseToken), before.attempts.find((a: { id: string }) => a.id === second.leaseToken));
    assert.equal(after.command.provider_tx_hash, null);
  });
});

test("SEAL composed receipt conflict preserves the retained hash and counts a hold rather than acknowledgement", async () => {
  await fixture(async (f) => {
    const retainedHash = "cd".repeat(32);
    const client = f.client(async () => {
      // Competing completion/requeue storage fixture; retain every guard and the
      // original matching attempt. Not a public/generic SEAL recovery operation.
      const token = (await f.snapshot()).command.lease_token;
      await f.pool.query("UPDATE motion_commands SET status='delivered',completed_at=clock_timestamp(),provider_tx_hash=$2,lease_token=NULL,lease_expires_at=NULL WHERE id=$1", [f.targets[0]!.commandId, retainedHash]);
      await f.pool.query("UPDATE motion_commands SET status='pending',completed_at=NULL,lease_token=$2,lease_expires_at=clock_timestamp()+interval '120 seconds' WHERE id=$1", [f.targets[0]!.commandId, token]);
      return Response.json({ tx_hash: hash });
    });
    const summary = await f.service(client).runOnce(); assert.equal(summary.held, 1); assert.equal(summary.acknowledged, 0);
    const stored = await f.snapshot(); assert.equal(stored.command.provider_tx_hash, retainedHash);
    assert.equal(stored.command.status, "blocked"); assert.equal(stored.command.last_error_code, "seal_receipt_conflict");
    assert.equal(stored.attempts[0].outcome, "blocked");
  });
});
