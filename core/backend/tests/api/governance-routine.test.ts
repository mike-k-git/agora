import assert from "node:assert/strict";
import { test } from "node:test";

import { createGovernanceRoutine } from "../../src/modules/motions/governance-routine";

type Options = Parameters<typeof createGovernanceRoutine>[0];
const phases = ["prepareOpen", "deliverOpen", "prepareClose", "deliverSeal", "finalizeResults"] as const;
function fixture(overrides: Partial<Options> = {}) {
  const calls: string[] = [], logs: object[] = [];
  const services: Options["services"] = {
    prepareOpen: { async runOnce() { calls.push("prepareOpen"); return { scanned: 1, created: 1, existing: 0, skipped: 0, failed: 0 }; }, async stop() { calls.push("stop:prepareOpen"); } },
    deliverOpen: { async runOnce() { calls.push("deliverOpen"); return { claimed: 1, delivered: 1, pending: 0, blocked: 0, cancelled: 0, leaseLost: 0 }; }, async stop() { calls.push("stop:deliverOpen"); } },
    prepareClose: { async runOnce() { calls.push("prepareClose"); return { scanned: 1, created: 1, existing: 0, notReady: 0, operatorRequired: 0, failed: 0 }; }, async stop() { calls.push("stop:prepareClose"); return "idle"; } },
    deliverSeal: { async runOnce() { calls.push("deliverSeal"); return { scanned: 1, claimed: 1, skipped: 0, dispatchRefused: 0, acknowledged: 1, retryScheduled: 0, held: 0, localHeld: 0, notApplied: 0, interruptedBeforeSend: 0 }; }, async stop() { calls.push("stop:deliverSeal"); return "idle"; } },
    finalizeResults: { async runOnce() { calls.push("finalizeResults"); return { scanned: 1, stored: 1, replay: 0, alreadyFinalized: 0, pending: 0, unavailable: 0, rejected: 0, operator: 0, stopped: 0, failed: 0 }; }, async stop() { calls.push("stop:finalizeResults"); return "drained"; } },
  };
  const logger = { error: (fields: object) => logs.push(fields) };
  return { calls, logs, services, logger, routine: createGovernanceRoutine({ services, logger, enabled: true, stopTimeoutMs: 10, ...overrides }) };
}

test("governance routine is disabled by default and manual", async () => {
  const f = fixture({ enabled: undefined });
  const result = await f.routine.runOnce(); assert.deepEqual(f.calls, []);
  for (const phase of phases) assert.equal(result[phase].kind, "not-run");
  assert.equal("start" in f.routine, false); assert.equal("finalize" in result, false);
});

test("governance routine executes sequential bounded phases and retains their distinct summaries", async () => {
  const f = fixture(), result = await f.routine.runOnce();
  assert.deepEqual(f.calls, phases);
  assert.equal(result.deliverSeal.kind, "completed");
  if (result.deliverSeal.kind === "completed") assert.equal(result.deliverSeal.summary.acknowledged, 1);
  assert.equal("result" in result, false); assert.equal("terminal" in result, false);
});

test("governance routine shares a single flight and never overlaps phases", async () => {
  const f = fixture(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const original = f.services.deliverOpen.runOnce;
  f.services.deliverOpen.runOnce = async () => { entered.resolve(); await release.promise; return original(); };
  const first = f.routine.runOnce(); assert.equal(f.routine.runOnce(), first); await entered.promise;
  assert.deepEqual(f.calls, ["prepareOpen"]); assert.equal(f.routine.runOnce(), first);
  release.resolve(); await first; assert.deepEqual(f.calls, phases);
});

test("governance routine isolates a failed phase so existing independent durable work can progress", async () => {
  for (const phase of phases) {
    const f = fixture(); f.services[phase].runOnce = async () => { throw new Error("private credentials user@example.test"); };
    const result = await f.routine.runOnce(); assert.equal(result[phase].kind, "failed");
    for (const other of phases.filter((name) => name !== phase)) assert.equal(result[other].kind, "completed");
    assert.deepEqual(f.logs, [{ phase, errorCode: "governance_phase_failed" }]);
  }
});

test("governance routine logger failure cannot replace phase disposition or suppress close/SEAL", async () => {
  const f = fixture(); f.logger.error = () => { throw new Error("private log text"); };
  f.services.prepareOpen.runOnce = async () => { throw new Error("private SQL"); };
  const result = await f.routine.runOnce(); assert.equal(result.prepareOpen.kind, "failed"); assert.equal(result.deliverSeal.kind, "completed");
});

test("governance routine stop signals every component despite a rejected child stop", async () => {
  const f = fixture(); f.services.deliverOpen.stop = async () => { f.calls.push("stop:deliverOpen"); throw new Error("private stop failure"); };
  assert.equal(await f.routine.stop(), "incomplete");
  assert.deepEqual(f.calls, phases.map((name) => `stop:${name}`));
  assert.equal((await f.routine.runOnce()).prepareOpen.kind, "not-run");
});

test("governance routine stop during OPEN never starts closing/SEAL and remains bounded", async () => {
  const f = fixture(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const original = f.services.deliverOpen.runOnce;
  f.services.deliverOpen.runOnce = async () => { entered.resolve(); await release.promise; return original(); };
  const run = f.routine.runOnce(); await entered.promise;
  const stop = f.routine.stop(); assert.equal(f.routine.stop(), stop); assert.equal(await stop, "timed-out");
  assert.deepEqual(f.calls, ["prepareOpen", ...phases.map((name) => `stop:${name}`)]);
  release.resolve(); const result = await run;
  assert.equal(result.prepareClose.kind, "not-run"); assert.equal(result.deliverSeal.kind, "not-run");
});

test("governance routine stop before its first microtask never starts a phase", async () => {
  const f = fixture(), run = f.routine.runOnce();
  assert.equal(await f.routine.stop(), "drained");
  const result = await run; for (const phase of phases) assert.equal(result[phase].kind, "not-run");
  assert.deepEqual(f.calls, phases.map((name) => `stop:${name}`));
});

test("governance routine propagates a child shutdown timeout instead of calling it drained", async () => {
  const f = fixture(); f.services.deliverSeal.stop = async () => "timed-out";
  assert.equal(await f.routine.stop(), "timed-out");
});

test("governance routine rejects invalid bounds", () => {
  for (const stopTimeoutMs of [0, NaN, 300001]) assert.throws(() => fixture({ stopTimeoutMs }));
});

test("governance routine single flight also covers dependency reentry", async () => {
  const f = fixture(); let reentrant: ReturnType<typeof f.routine.runOnce> | undefined;
  const original = f.services.prepareOpen.runOnce;
  f.services.prepareOpen.runOnce = async () => { reentrant = f.routine.runOnce(); return original(); };
  const run = f.routine.runOnce(); await run; assert.equal(reentrant, run); assert.deepEqual(f.calls, phases);
});

test("governance routine retains its originally owned components if the caller replaces a property", async () => {
  const f = fixture();
  f.services.prepareClose = { async runOnce() { throw new Error("replacement must not run"); }, async stop() { throw new Error("replacement must not stop"); } };
  assert.equal((await f.routine.runOnce()).prepareClose.kind, "completed");
  assert.equal(await f.routine.stop(), "drained");
});

test("governance routine stop bounds a stalled child even without an active routine pass", async () => {
  const f = fixture(), release = Promise.withResolvers<void>();
  f.services.prepareOpen.stop = () => release.promise;
  assert.equal(await f.routine.stop(), "timed-out"); release.resolve();
});

test("governance stop signals every child synchronously before returning its drain promise",async()=>{
 const f=fixture();const stopping=f.routine.stop();
 assert.deepEqual(f.calls,phases.map(name=>`stop:${name}`));
 assert.equal(await stopping,"drained");
});

test("governance stop publishes one drain promise before a child can synchronously re-enter it",async()=>{
 const f=fixture();let nested:ReturnType<typeof f.routine.stop>|undefined;
 f.services.deliverOpen.stop=async()=>{f.calls.push("stop:deliverOpen");nested=f.routine.stop();};
 const first=f.routine.stop();assert.equal(first,nested);assert.equal(await first,"drained");
 assert.deepEqual(f.calls,phases.map(name=>`stop:${name}`));
});
