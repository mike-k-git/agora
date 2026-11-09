import assert from "node:assert/strict";
import { test } from "node:test";
import { measureGovernance, measureGovernanceDrain, phases, type Workload } from "../performance/helpers/governance-capacity";

const config: Workload = { name: "regression", itemsPerPhase: 6, pageSize: 2, resultPageSize: 2, cadenceMs: 1,
  providerDelayMs: 1, proofDelayMs: 3, revisitTargetMs: 60_000, queueWaitTargetMs: 60_000, maxRunMs: 5000 };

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

for (const change of [{ itemsPerPhase: 0 }, { pageSize: 101 }, { resultPageSize: 101 }, { cadenceMs: 0 }, { proofDelayMs: 251 }, { maxRunMs: 60_001 }, { secret: "unaccepted" }]) {
  test(`probe refuses invalid bounds/unknown fields ${Object.keys(change)[0]}`, async () => {
    await assert.rejects(measureGovernance({ ...config, ...change }));
  });
}

test("probe run bound fails rather than reporting a partial backlog as success", async () => {
  await assert.rejects(measureGovernance({ ...config, itemsPerPhase: 100, providerDelayMs: 20, maxRunMs: 50 }), /run bound/u);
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
