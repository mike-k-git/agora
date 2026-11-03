import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import type { MotionDeliveryClaim, MotionOpenDeliveryRepository } from "../../src/modules/motions/delivery-repository";
import { createOpenDeliveryService } from "../../src/modules/motions/open-delivery";
import type { MotionOpenResult, VmsOpenClient } from "../../src/modules/motions/vms-open-client";

const txHash = "ab".repeat(32);
const claim: MotionDeliveryClaim = {
  commandId: randomUUID(), motionId: randomUUID(), type: "OPEN",
  attemptCount: 1, leaseToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + 120_000),
};
const snapshot = {
  motionId: claim.motionId,
  passingThreshold: new Prisma.Decimal("0.5000"), quorumBasis: "HEADCOUNT" as const,
  quorumThreshold: new Prisma.Decimal("0.5000"),
  units: [{ unitId: randomUUID(), weight: new Prisma.Decimal("1.0000"), authorizations: [{ userId: randomUUID() }] }],
};

function fakeRepository(claims = [claim]) {
  const pending = [...claims];
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const repository: MotionOpenDeliveryRepository = {
    async claimPending(...args) { calls.push({ method: "claim", args }); return pending.splice(0, args[0]); },
    async getSnapshot(...args) { calls.push({ method: "snapshot", args }); return snapshot; },
    async beginDispatch(...args) { calls.push({ method: "dispatch", args }); return true; },
    async applyResult(...args) {
      calls.push({ method: "apply", args });
      const result = args[1];
      return { applied: true, kind: result.kind === "success" ? "delivered"
        : result.kind === "cancelled" ? "cancelled"
        : result.kind === "retry" || result.kind === "retry-or-cancel" ? "retry" : "blocked" };
    },
  };
  return { repository, calls };
}
function create(repository: MotionOpenDeliveryRepository, open: VmsOpenClient["open"], options: { enabled?: boolean; stopTimeoutMs?: number; leaseSeconds?: number } = {}) {
  const logs: object[] = [];
  const service = createOpenDeliveryService({
    repository, client: { requestTimeoutMs: 40_000, open }, enabled: true,
    random: () => 1, logger: { info: (object) => logs.push(object), error: (object) => logs.push(object) },
    ...options,
  });
  return { service, logs };
}

test("OPEN delivery loads a frozen snapshot and checks ownership immediately before HTTP", async () => {
  const { repository, calls } = fakeRepository();
  const { service } = create(repository, async (received) => {
    assert.equal(received, snapshot);
    assert.deepEqual(calls.map((call) => call.method), ["claim", "snapshot", "dispatch"]);
    return { kind: "success", txHash };
  });
  const result = await service.runOnce();
  assert.equal(result.delivered, 1);
  assert.deepEqual(calls[0]!.args, [1, 120]);
  assert.equal(calls[2]!.args[1], 110);
  assert.equal(calls.find((call) => call.method === "apply")!.args[0], claim);
});

test("a lost or under-budget OPEN claim never calls the client", async () => {
  const { repository } = fakeRepository();
  repository.beginDispatch = async () => false;
  let sent = 0;
  const result = await create(repository, async () => { sent += 1; return { kind: "success", txHash }; }).service.runOnce();
  assert.equal(sent, 0); assert.equal(result.leaseLost, 1);
});

test("disabled OPEN service does not claim or send work", async () => {
  const { repository, calls } = fakeRepository();
  const { service } = create(repository, async () => { throw new Error("must not send"); }, { enabled: false });
  service.start();
  assert.equal((await service.runOnce()).claimed, 0);
  assert.deepEqual(calls, []);
  await service.stop();
});

test("single-flight OPEN passes do not pre-lease their second request", async () => {
  const { repository, calls } = fakeRepository([claim, { ...claim, commandId: randomUUID(), leaseToken: randomUUID() }]);
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { service } = create(repository, async () => { started.resolve(); await release.promise; return { kind: "success", txHash }; });
  const first = service.runOnce(), second = service.runOnce();
  assert.equal(first, second);
  await started.promise;
  assert.equal(calls.filter((call) => call.method === "claim").length, 1);
  release.resolve();
  assert.equal((await first).delivered, 2);
});

for (const kind of ["retry", "retry-or-cancel"] as const) {
  test(`${kind} remains a durable retry, not automatic cancellation`, async () => {
    const { repository, calls } = fakeRepository([{ ...claim, attemptCount: 3 }]);
    const result = await create(repository, async () => ({ kind, errorCode: "anchoring_incomplete" })).service.runOnce();
    assert.equal(result.pending, 1); assert.equal(result.cancelled, 0);
    assert.equal(calls.find((call) => call.method === "apply")!.args[2], 120);
  });
}

test("missing snapshots and local client failures are operator outcomes without payload logs", async () => {
  for (const missing of [false, true]) {
    const { repository, calls } = fakeRepository();
    if (missing) repository.getSnapshot = async () => null;
    let sent = 0;
    const { service, logs } = create(repository, async () => { sent += 1; throw new Error(snapshot.units[0]!.authorizations[0]!.userId); });
    assert.equal((await service.runOnce()).blocked, 1);
    assert.equal(sent, missing ? 0 : 1);
    assert.equal((calls.find((call) => call.method === "apply")!.args[1] as MotionOpenResult).kind, "operator");
    assert.equal(JSON.stringify(logs).includes(snapshot.units[0]!.authorizations[0]!.userId), false);
  }
});

test("stale OPEN completion is not reported as delivered", async () => {
  const { repository } = fakeRepository();
  repository.applyResult = async () => ({ applied: false, kind: "delivered" });
  const result = await create(repository, async () => ({ kind: "success", txHash })).service.runOnce();
  assert.equal(result.delivered, 0); assert.equal(result.leaseLost, 1);
});

test("OPEN persistence failure is not misclassified as a client or successful delivery", async () => {
  const { repository } = fakeRepository();
  repository.applyResult = async () => { throw new Error("database unavailable"); };
  await assert.rejects(create(repository, async () => ({ kind: "success", txHash })).service.runOnce(), /database unavailable/u);
});

test("bounded shutdown stops new claims but allows an owned in-flight result to finish", async () => {
  const { repository, calls } = fakeRepository([claim, { ...claim, commandId: randomUUID() }]);
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { service, logs } = create(repository, async () => { started.resolve(); await release.promise; return { kind: "success", txHash }; }, { stopTimeoutMs: 10 });
  const pass = service.runOnce(); await started.promise;
  await service.stop();
  assert.ok(logs.some((entry) => "stopTimeoutMs" in entry));
  release.resolve();
  assert.equal((await pass).delivered, 1);
  assert.equal(calls.filter((call) => call.method === "claim").length, 1);
  assert.equal((await service.runOnce()).claimed, 0);
});

test("OPEN worker rejects a lease shorter than the real client and completion budgets", () => {
  assert.throws(() => create(fakeRepository().repository, async () => ({ kind: "success", txHash }), { leaseSeconds: 60 }));
});

test("one operator-blocked OPEN does not prevent a later command from progressing", async () => {
  const { repository } = fakeRepository([claim, { ...claim, commandId: randomUUID(), leaseToken: randomUUID() }]);
  let sent = 0;
  const summary = await create(repository, async () => ++sent === 1
    ? { kind: "operator", errorCode: "http_500" }
    : { kind: "success", txHash }).service.runOnce();
  assert.equal(summary.blocked, 1); assert.equal(summary.delivered, 1); assert.equal(summary.claimed, 2);
});

test("OPEN delivery stop during dispatch permission never starts a later HTTP send",async()=>{
 const {repository,calls}=fakeRepository();const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();let sends=0;
 repository.beginDispatch=async()=>{entered.resolve();await release.promise;return true;};
 const {service}=create(repository,async()=>{sends++;return {kind:"success",txHash};},{stopTimeoutMs:5});
 const running=service.runOnce();await entered.promise;await service.stop();release.resolve();
 const result=await running;assert.equal(sends,0);assert.equal(result.delivered,0);assert.ok(!calls.some(call=>call.method==="apply"));
});
