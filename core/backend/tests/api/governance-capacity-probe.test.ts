import assert from "node:assert/strict";
import { test } from "node:test";
import { measureGovernance, measureGovernanceDrain, observeOpenCompletion, phases, type Workload } from "../performance/helpers/governance-capacity";

const config: Workload = { name: "regression", chain: "anvil", itemsPerPhase: 6, pageSize: 2, openPageSize: 2, sealPageSize: 2, resultPageSize: 2, cadenceMs: 1, timeScale: 1,
  openDelayMs: 1, sealDelayMs: 2, tallyDelayMs: 1, proofDelayMs: 3, votingWindowMs: 1_800_000, openWindowTargetBps: 1000, revisitTargetMs: 60_000, queueWaitTargetMs: 60_000, maxRunMs: 5000 };

test("scheduler probe completes every independent backlog with ordered nonoverlapping sweeps", async () => {
  const result = await measureGovernance(config);
  assert.equal(result.sweeps, 3);
  assert.equal(result.sweepDurationsMs.length, 3);
  assert.equal(result.revisitSamples, 2);
  assert.equal(result.maxConcurrentPhaseWork, 1);
  assert.deepEqual(result.observationTargets, { revisitMet: true, queueWaitMet: true });
  for (const phase of phases) {
    assert.equal(result.phases[phase]!.processed, 6);
    assert.equal(result.phases[phase]!.remaining, 0);
    assert.equal(result.phases[phase]!.visits, 3);
    assert.equal(result.phases[phase]!.maxItemsPerVisit, 2);
  }
  assert.equal(result.admissionClosed, true);
  assert.equal(result.poolBoundaryReleased, true);
});

test("scheduler probe reports missed observation targets without hiding completed work", async () => {
  const result = await measureGovernance({ ...config, revisitTargetMs: 1, queueWaitTargetMs: 1 });
  assert.deepEqual(result.observationTargets, { revisitMet: false, queueWaitMet: false });
  assert.equal(result.sweeps, 3);
});

test("a single sweep cannot claim a measured revisit interval", async () => {
  const result = await measureGovernance({ ...config, itemsPerPhase: 1 });
  assert.equal(result.revisitSamples, 0);
  assert.equal(result.maxOpenCloseRevisitMs, null);
  assert.equal(result.observationTargets.revisitMet, null);
});

test("probe drains held work after its stop bound and keeps all later admission closed", async () => {
  const result = await measureGovernanceDrain();
  assert.equal(result.stopOutcome, "timed-out");
  assert.equal(result.signalledChildren, 5);
  assert.equal(result.poolHeldPastStopWait, true);
  assert.equal(result.noWorkAfterStop, true);
});

for (const change of [{ itemsPerPhase: 0 }, { pageSize: 101 }, { openPageSize: 0 }, { sealPageSize: 101 }, { resultPageSize: 101 }, { cadenceMs: 0 }, { openDelayMs: 120_001 }, { votingWindowMs: 1_799_999 }, { openWindowTargetBps: 0 }, { chain: "unknown" }, { timeScale: 2 }, { maxRunMs: 60_001 }, { secret: "unaccepted" }, { openDelayMs: 2000 }, { providerDelayMs: 1 }]) {
  test(`probe refuses invalid bounds/unknown fields ${Object.keys(change)[0]}`, async () => {
    await assert.rejects(measureGovernance({ ...config, ...change }));
  });
}

test("probe run bound fails rather than reporting a partial backlog as success", async () => {
  await assert.rejects(measureGovernance({ ...config, itemsPerPhase: 100, openDelayMs: 20, maxRunMs: 50 }), /run bound/u);
});


test("smaller result pages retain the other phase quotas and drain every queue", async () => {
  const result = await measureGovernance({ ...config, resultPageSize: 1 });
  assert.equal(result.sweeps, 6);
  assert.equal(result.phases.finalizeResults!.processed, 6);
  assert.equal(result.phases.prepareOpen!.processed, 6);
  assert.equal(result.phases.prepareOpen!.visits, 6);
  assert.equal(result.phases.prepareOpen!.maxItemsPerVisit, 2);
  assert.equal(result.phases.finalizeResults!.maxItemsPerVisit, 1);
  assert.equal(result.maxConcurrentPhaseWork, 1);
});


test("Fuji model keeps OPEN, SEAL, tally/proof costs and page quotas independent", async () => {
  const result = await measureGovernance({ ...config, chain: "fuji", itemsPerPhase: 4,
    openDelayMs: 4, sealDelayMs: 3, tallyDelayMs: 0, proofDelayMs: 1,
    openPageSize: 1, sealPageSize: 2, resultPageSize: 4 });
  assert.equal(result.config.chain, "fuji");
  assert.equal(result.phases.deliverOpen!.configuredItemDelayMs, 4);
  assert.equal(result.phases.deliverSeal!.configuredItemDelayMs, 3);
  assert.equal(result.phases.finalizeResults!.configuredItemDelayMs, 1);
  assert.equal(result.phases.deliverOpen!.maxItemsPerVisit, 1);
  assert.equal(result.phases.deliverSeal!.maxItemsPerVisit, 2);
  assert.equal(result.phases.finalizeResults!.maxItemsPerVisit, 4);
  for (const phase of ["deliverOpen", "deliverSeal"] as const) {
    assert.equal(result.requests[phase].length, 4);
    assert.deepEqual(result.requests[phase].map((request) => request.ordinal), [1, 2, 3, 4]);
    assert.ok(result.requests[phase].every((request) => request.configuredDelayMs === (phase === "deliverOpen" ? 4 : 3)));
    assert.ok(result.requests[phase].every((request) => request.durationMs >= 0 && request.completionMs >= request.queueWaitMs));
  }
  assert.equal(result.openWindow.serialOpenLowerBoundMs, 16);
});

for (const boundary of [
  { completion: 99, beforeClose: true, withinTarget: true },
  { completion: 100, beforeClose: true, withinTarget: true },
  { completion: 101, beforeClose: true, withinTarget: false },
  { completion: 999, beforeClose: true, withinTarget: false },
  { completion: 1000, beforeClose: false, withinTarget: false },
  { completion: 1001, beforeClose: false, withinTarget: false },
]) {
  test(`OPEN window share uses completion and strict close boundary at ${boundary.completion}`, () => {
    const observation = observeOpenCompletion(boundary.completion, 1000, 1000);
    assert.equal(observation.usedPercent, boundary.completion / 10);
    assert.equal(observation.beforeClose, boundary.beforeClose);
    assert.equal(observation.withinTarget, boundary.withinTarget);
  });
}

test("scaled request completion, not request start, determines the OPEN window share", async () => {
  const result = await measureGovernance({ ...config, itemsPerPhase: 1, chain: "fuji", timeScale: 1000,
    cadenceMs: 1000, openDelayMs: 30_000, sealDelayMs: 0, tallyDelayMs: 0, proofDelayMs: 0,
    openWindowTargetBps: 100 });
  const request = result.requests.deliverOpen[0]!;
  const expected = observeOpenCompletion(request.completionMs, result.config.votingWindowMs, result.config.openWindowTargetBps);
  assert.ok(Math.abs(result.openWindow.maxUsedPercent - expected.usedPercent) <= 0.01);
  assert.equal(result.openWindow.targetMet, expected.withinTarget);
  assert.equal(result.openWindow.lateCompletions, Number(!expected.beforeClose));
  assert.equal(result.openWindow.serialOpenLowerBoundMs, 30_000);
  assert.ok(request.durationMs > 0);
});
