import assert from "node:assert/strict";
import { test } from "node:test";
import { createSealDeliveryService, InvalidSealOrchestrationInputError } from "../../src/modules/motions/seal-delivery";
import type { SealDeliveryClaim } from "../../src/modules/motions/seal-delivery-repository";
import type { PreparedSeal, SealObservation } from "../../src/modules/motions/vms-seal-client";

type Dependencies = Parameters<typeof createSealDeliveryService>[0];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const target = (n: number) => ({ commandId: uuid(n), motionId: uuid(n + 100) });
const hash = "ab".repeat(32);
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function fixture(count = 1) {
  const rows = Array.from({ length: count }, (_, i) => target(i + 1));
  const pending = new Map(rows.map((row) => [row.commandId, { ...row }]));
  const trace: string[] = [], logs: object[] = [], claims: SealDeliveryClaim[] = [];
  const localCalls: unknown[] = [], failureCalls: unknown[] = [], discovery: unknown[] = [];
  const handle = Object.freeze({}) as PreparedSeal;
  const repository: Dependencies["repository"] = {
    async listPendingCandidates(limit, after) {
      trace.push("list"); discovery.push([limit, after]);
      return [...pending.values()].filter((t) => after === undefined || t.commandId > after).slice(0, limit);
    },
    async tryClaim(t, leaseSeconds) {
      trace.push(`claim:${t.commandId}`); assert.equal(leaseSeconds, 120);
      const claim: SealDeliveryClaim = { ...t, type: "SEAL", leaseToken: uuid(200 + Number(t.commandId.slice(-3))), attemptCount: 1,
        leaseExpiresAt: new Date(0) }; // metadata must not become JS-clock authority
      claims.push(claim); return claim;
    },
    async beginDispatch(c, allowance) { trace.push(`permission:${c.commandId}`); assert.equal(allowance, 70); return true; },
    async recordAcknowledgement(c, receipt) {
      trace.push(`ack:${c.commandId}`); assert.equal(receipt, hash); pending.delete(c.commandId);
      return { kind: "recorded", applied: true };
    },
    async recordFailure(c, diagnostic) {
      trace.push(`failure:${c.commandId}`); failureCalls.push(structuredClone(diagnostic)); pending.delete(c.commandId);
      return { kind: "recorded", applied: true };
    },
    async finishLocalFailure(c, failure) {
      trace.push(`local:${c.commandId}`); localCalls.push(structuredClone(failure)); pending.delete(c.commandId);
      return { kind: "recorded", applied: true };
    },
  };
  const client: Dependencies["client"] = {
    requestTimeoutMs: 1000,
    async prepare(motionId) { trace.push(`prepare:${motionId}`); return { kind: "prepared", request: handle }; },
    async send(request) { trace.push("send"); assert.equal(request, handle); return { kind: "anchor-receipt", txHash: hash }; },
  };
  const options: Dependencies = { repository, client, logger: {
    info: (fields) => logs.push(fields), error: (fields) => logs.push(fields),
  }, enabled: true, pageSize: 10, leaseSeconds: 120, minimumRemainingSeconds: 70, stopTimeoutMs: 100 };
  return { rows, pending, trace, logs, claims, localCalls, failureCalls, discovery, repository, client, handle, options,
    service: (overrides: Partial<Dependencies> = {}) => createSealDeliveryService({ ...options, ...overrides }) };
}
const zero = { scanned: 0, claimed: 0, skipped: 0, dispatchRefused: 0, acknowledged: 0,
  retryScheduled: 0, held: 0, localDelayed: 0, notApplied: 0, interruptedBeforeSend: 0 };

test("SEAL orchestration is disabled by default and has no polling/start API", async () => {
  const f = fixture(), service = f.service({ enabled: undefined });
  assert.deepEqual(await service.runOnce(), zero); assert.equal(await service.stop(), "idle");
  assert.deepEqual(await service.runOnce(), zero); assert.deepEqual(f.trace, []); assert.equal("start" in service, false);
});

test("SEAL shutdown before the queued pass starts prevents even discovery IO", async () => {
  const f = fixture(), service = f.service();
  const running = service.runOnce(), stopping = service.stop();
  assert.deepEqual(await running, zero); assert.equal(await stopping, "drained"); assert.deepEqual(f.trace, []);
});

test("SEAL orchestration rejects unsafe capacity and lease/HTTP/component-floor relationships", () => {
  const f = fixture();
  for (const invalid of [{ pageSize: 0 }, { pageSize: 101 }, { pageSize: 1.5 }, { leaseSeconds: 70 },
    { minimumRemainingSeconds: 66 }, { minimumRemainingSeconds: 0 }, { stopTimeoutMs: 0 }, { stopTimeoutMs: 300001 },
    { enabled: "false" }, { client: { ...f.client, requestTimeoutMs: 240000 } }]) {
    assert.throws(() => f.service(invalid as Partial<Dependencies>), InvalidSealOrchestrationInputError);
  }
  assert.deepEqual(f.trace, []);
});

test("SEAL orchestration completes each observation before the next claim, without lease metadata authority", async () => {
  const f = fixture(2), service = f.service();
  const summary = await service.runOnce(); assert.deepEqual(summary, { ...zero, scanned: 2, claimed: 2, acknowledged: 2 });
  assert.deepEqual(f.trace, ["list", `claim:${uuid(1)}`, `prepare:${uuid(101)}`, `permission:${uuid(1)}`, "send", `ack:${uuid(1)}`,
    `claim:${uuid(2)}`, `prepare:${uuid(102)}`, `permission:${uuid(2)}`, "send", `ack:${uuid(2)}`]);
  assert.equal(summary.acknowledged, 2); assert.equal("finalized" in summary, false);
  for (const secret of [hash, uuid(1), uuid(101), f.claims[0]!.leaseToken]) assert.equal(JSON.stringify(f.logs).includes(secret), false);
});

test("SEAL orchestration is single-flight, including reentrant discovery", async () => {
  const f = fixture(); let service: ReturnType<typeof createSealDeliveryService>, reentrant: Promise<unknown> | undefined;
  const list = f.repository.listPendingCandidates;
  f.repository.listPendingCandidates = async (...args) => { reentrant = service.runOnce(); return list(...args); };
  service = f.service(); const first = service.runOnce(), second = service.runOnce();
  assert.equal(first, second); await first; assert.equal(reentrant, first); assert.equal(f.trace.filter((e) => e === "send").length, 1);
});

test("SEAL orchestration never preleases while send or acknowledgement persistence is waiting", async () => {
  const f = fixture(2), sending = deferred<void>(), releaseSend = deferred<void>(), persisting = deferred<void>(), releasePersist = deferred<void>();
  const send = f.client.send, ack = f.repository.recordAcknowledgement; let sends = 0;
  f.client.send = async (request) => { if (++sends === 1) { sending.resolve(); await releaseSend.promise; } return send(request); };
  f.repository.recordAcknowledgement = async (...args) => { if (args[0].commandId === uuid(1)) { persisting.resolve(); await releasePersist.promise; } return ack(...args); };
  const run = f.service().runOnce(); await sending.promise; assert.equal(f.claims.length, 1);
  releaseSend.resolve(); await persisting.promise; assert.equal(f.claims.length, 1);
  releasePersist.resolve(); assert.equal((await run).acknowledged, 2);
});

test("SEAL orchestration advances past busy/invalid candidates and wraps its bounded discovery cursor", async () => {
  const f = fixture(3), claim = f.repository.tryClaim;
  f.repository.tryClaim = async (...args) => args[0].commandId !== uuid(3) ? null : claim(...args);
  const service = f.service({ pageSize: 2 });
  assert.deepEqual(await service.runOnce(), { ...zero, scanned: 2, skipped: 2 });
  assert.deepEqual(await service.runOnce(), { ...zero, scanned: 1, claimed: 1, acknowledged: 1 });
  assert.deepEqual(await service.runOnce(), { ...zero, scanned: 2, skipped: 2 });
  assert.deepEqual(f.discovery, [[2, undefined], [2, uuid(2)], [2, undefined]]);
});

test("SEAL orchestration never sends after dispatch refusal", async () => {
  const f = fixture(); f.repository.beginDispatch = async () => false;
  assert.deepEqual(await f.service().runOnce(), { ...zero, scanned: 1, claimed: 1, dispatchRefused: 1 });
  assert.equal(f.trace.includes("send"), false); assert.deepEqual(f.localCalls, []); assert.deepEqual(f.failureCalls, []);
});

for (const phase of ["claimed", "dispatching"] as const) test(`SEAL orchestration routes every no-fetch code through the actual ${phase} phase`, async () => {
  for (const errorCode of ["invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation", "seal_signing_failure", "seal_deadline_reached", "seal_credential_expired"] as const) {
    const f = fixture();
    if (phase === "claimed") f.client.prepare = async () => ({ kind: "not-sent", errorCode });
    else f.client.send = async () => ({ kind: "not-sent", errorCode });
    assert.deepEqual(await f.service().runOnce(), { ...zero, scanned: 1, claimed: 1, localDelayed: 1 });
    assert.deepEqual(f.localCalls, [{ phase, errorCode }]); assert.deepEqual(f.failureCalls, []);
    assert.equal(f.trace.some((e) => e.startsWith("permission:")), phase === "dispatching");
  }
});

test("SEAL orchestration maps retry/unknown/hold classes without service-token resend or result promotion", async () => {
  for (const [observation, expected, outcome] of [
    [{ kind: "documented-retry", errorCode: "anchor_insufficient_funds" }, { kind: "documented-retry", errorCode: "anchor_insufficient_funds" }, "retryScheduled"],
    [{ kind: "documented-retry", errorCode: "chain_unavailable" }, { kind: "documented-retry", errorCode: "chain_unavailable" }, "retryScheduled"],
    [{ kind: "transport-unknown", errorCode: "seal_transport_failure" }, { kind: "transport-unknown", errorCode: "transport_failure" }, "retryScheduled"],
    [{ kind: "reconcile-required", errorCode: "motion_not_open" }, { kind: "reconcile-required", errorCode: "seal_reconcile" }, "held"],
    [{ kind: "operator-required", errorCode: "http_401" }, { kind: "operator-required", errorCode: "http_401" }, "held"],
    [{ kind: "operator-required", errorCode: "http_500" }, { kind: "operator-required", errorCode: "http_500" }, "held"],
  ] as const) {
    const f = fixture(); let sends = 0;
    f.client.send = async () => { sends++; return observation; };
    assert.deepEqual(await f.service().runOnce(), { ...zero, scanned: 1, claimed: 1, [outcome]: 1 });
    assert.deepEqual(f.failureCalls, [expected]); assert.equal(sends, 1); assert.deepEqual(f.localCalls, []);
  }
});

test("SEAL orchestration catches only client throws: preparation is local, send is conservatively unknown", async () => {
  const before = fixture(); before.client.prepare = async () => { throw new Error("private signing text"); };
  assert.equal((await before.service().runOnce()).localDelayed, 1);
  assert.deepEqual(before.localCalls, [{ phase: "claimed", errorCode: "invalid_seal_preparation" }]);
  const after = fixture(); after.client.send = async () => { throw new Error("private transport text"); };
  assert.equal((await after.service().runOnce()).retryScheduled, 1);
  assert.deepEqual(after.failureCalls, [{ kind: "transport-unknown", errorCode: "transport_failure" }]);
});

for (const path of ["receipt", "failure", "local"] as const) test(`SEAL orchestration propagates ${path} persistence failure without recasting or claiming later work`, async () => {
  const f = fixture(2), secret = new Error("private SQL JWT receipt ballot password"); secret.name = "private-identity";
  if (path === "receipt") f.repository.recordAcknowledgement = async () => { throw secret; };
  else if (path === "failure") {
    f.client.send = async () => ({ kind: "documented-retry", errorCode: "chain_unavailable" });
    f.repository.recordFailure = async () => { throw secret; };
  } else {
    f.client.prepare = async () => ({ kind: "not-sent", errorCode: "seal_signing_failure" });
    f.repository.finishLocalFailure = async () => { throw secret; };
  }
  await assert.rejects(f.service().runOnce(), (error) => error === secret);
  assert.equal(f.claims.length, 1); assert.deepEqual(f.logs, [{ errorCode: "seal_delivery_pass_failed" }]);
  assert.equal(JSON.stringify(f.logs).includes("private"), false);
});

test("SEAL orchestration preserves the original failure even when its error logger throws", async () => {
  const f = fixture(), original = new Error("original persistence failure");
  f.repository.recordAcknowledgement = async () => { throw original; };
  f.options.logger.error = () => { throw new Error("private logger failure"); };
  await assert.rejects(f.service().runOnce(), (error) => error === original);
});

test("SEAL orchestration does not count stale observations as applied acknowledgement or disposition", async () => {
  const f = fixture(); f.repository.recordAcknowledgement = async () => ({ kind: "stale-owner", applied: false });
  assert.deepEqual(await f.service().runOnce(), { ...zero, scanned: 1, claimed: 1, notApplied: 1 });
});

test("SEAL orchestration counts an applied receipt conflict as a hold, not an acknowledgement", async () => {
  const f = fixture(); f.repository.recordAcknowledgement = async () => ({ kind: "conflict", applied: true });
  assert.deepEqual(await f.service().runOnce(), { ...zero, scanned: 1, claimed: 1, held: 1 });
  assert.deepEqual(f.failureCalls, [], "the fenced receipt writer already applied the conflict hold");
});

for (const stage of ["discovery", "claim", "prepare", "permission"] as const) test(`SEAL shutdown during ${stage} stops new sends without fabricated disposition`, async () => {
  const f = fixture(2), entered = deferred<void>(), release = deferred<void>();
  if (stage === "discovery") {
    const original = f.repository.listPendingCandidates;
    f.repository.listPendingCandidates = async (...args) => { entered.resolve(); await release.promise; return original(...args); };
  } else if (stage === "claim") {
    const original = f.repository.tryClaim;
    f.repository.tryClaim = async (...args) => { const result = await original(...args); entered.resolve(); await release.promise; return result; };
  } else if (stage === "prepare") {
    const original = f.client.prepare;
    f.client.prepare = async (...args) => { const result = await original(...args); entered.resolve(); await release.promise; return result; };
  } else {
    const original = f.repository.beginDispatch;
    f.repository.beginDispatch = async (...args) => { const result = await original(...args); entered.resolve(); await release.promise; return result; };
  }
  const service = f.service(), running = service.runOnce(); await entered.promise;
  const stopping = service.stop(); release.resolve(); const summary = await running; assert.equal(await stopping, "drained");
  assert.equal(summary.interruptedBeforeSend, stage === "discovery" ? 0 : 1);
  assert.equal(f.trace.includes("send"), false); assert.deepEqual(f.localCalls, []); assert.deepEqual(f.failureCalls, []);
  const count = f.trace.length; assert.deepEqual(await service.runOnce(), zero); assert.equal(f.trace.length, count);
});

test("SEAL bounded shutdown is not remote cancellation: late observation persists, but no new claim/send starts", async () => {
  const f = fixture(2), entered = deferred<void>(), release = deferred<SealObservation>();
  f.client.send = async () => { entered.resolve(); return release.promise; };
  const service = f.service({ stopTimeoutMs: 10 }), running = service.runOnce(); await entered.promise;
  assert.equal(await service.stop(), "timed-out"); assert.deepEqual(await service.runOnce(), zero);
  release.resolve({ kind: "anchor-receipt", txHash: hash }); assert.equal((await running).acknowledged, 1);
  assert.equal(f.claims.length, 1); assert.equal(await service.stop(), "idle");
  assert.equal(JSON.stringify(f.logs).includes(hash), false);
});

test("SEAL orchestration captures discovery/claim/preparation primitives before later dependency mutation", async () => {
  const f = fixture(2), original = f.client.prepare, originalPermission = f.repository.beginDispatch;
  const wrapper = { kind: "prepared" as const, request: f.handle };
  f.client.prepare = async (...args) => { await original(...args); return wrapper; };
  f.repository.beginDispatch = async (claim, allowance) => {
    const expected = target(f.claims.length); assert.equal(claim.commandId, expected.commandId); assert.equal(claim.motionId, expected.motionId);
    f.claims[0]!.leaseToken = uuid(999); f.claims[0]!.motionId = uuid(998);
    if (f.claims.length === 1) f.pending.get(uuid(2))!.motionId = uuid(997);
    wrapper.request = Object.freeze({}) as PreparedSeal;
    assert.equal(claim.motionId, expected.motionId); assert.notEqual(claim.leaseToken, uuid(999));
    return originalPermission(claim, allowance);
  };
  // Use a fresh wrapper request for the second preparation, but mutate the first
  // only after it has been captured and passed to permission.
  let prepared = 0;
  f.client.prepare = async (...args) => { await original(...args); return ++prepared === 1 ? wrapper : { kind: "prepared", request: f.handle }; };
  assert.equal((await f.service().runOnce()).acknowledged, 2);
});

test("SEAL orchestration refuses oversized/out-of-order pages and mismatched claim targets before sending", async () => {
  for (const mode of ["oversized", "order", "claim"] as const) {
    const f = fixture(2);
    if (mode === "oversized") f.repository.listPendingCandidates = async () => [target(1), target(2)];
    if (mode === "order") f.repository.listPendingCandidates = async () => [target(2), target(1)];
    if (mode === "claim") f.repository.tryClaim = async () => ({ ...target(2), type: "SEAL", leaseToken: uuid(201), attemptCount: 1, leaseExpiresAt: new Date() });
    await assert.rejects(f.service({ pageSize: mode === "oversized" ? 1 : 2 }).runOnce(), InvalidSealOrchestrationInputError);
    assert.equal(f.trace.includes("send"), false);
  }
});
