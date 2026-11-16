import { cpus } from "node:os";
import { z } from "zod";
import { measureGovernance, measureGovernanceDrain, workloadSchema, type Workload } from "./helpers/governance-capacity";

// Fuji OPEN/SEAL hypotheses come from #350 owner review, not a live sample.
// Tally/proof inputs and the 10% OPEN-window target are exploratory assumptions.
const base: Omit<Workload, "name"> = { chain: "fuji", itemsPerPhase: 100,
  pageSize: 10, openPageSize: 10, sealPageSize: 10, resultPageSize: 10,
  cadenceMs: 1000, timeScale: 100, openDelayMs: 7000, sealDelayMs: 7000,
  tallyDelayMs: 100, proofDelayMs: 200, votingWindowMs: 1_800_000,
  openWindowTargetBps: 1000, revisitTargetMs: 60_000, queueWaitTargetMs: 180_000, maxRunMs: 60_000 };
const defaults: Workload[] = [
  { ...base, name: "anvil-model", chain: "anvil", itemsPerPhase: 20,
    openPageSize: 5, sealPageSize: 5, resultPageSize: 5, cadenceMs: 10, timeScale: 1,
    openDelayMs: 2, sealDelayMs: 2, tallyDelayMs: 2, proofDelayMs: 20 },
  { ...base, name: "fuji-7s" },
  { ...base, name: "fuji-16s", openDelayMs: 16_000, sealDelayMs: 16_000 },
  { ...base, name: "fuji-small-open-seal", openPageSize: 2, sealPageSize: 2 },
  { ...base, name: "fuji-small-seal", sealPageSize: 2 },
  { ...base, name: "fuji-small-results", resultPageSize: 2 },
];
const report = (value: object) => console.log(JSON.stringify(value));
async function main() {
  const workloads = z.array(workloadSchema).min(1).max(8).parse(process.env.CORE_GOVERNANCE_PROBE_WORKLOADS
    ? JSON.parse(process.env.CORE_GOVERNANCE_PROBE_WORKLOADS) : defaults);
  const samples = z.string().regex(/^[1-3]$/u).transform(Number).parse(process.env.CORE_GOVERNANCE_PROBE_SAMPLES ?? "2");
  report({ kind: "environment", node: process.version, architecture: process.arch,
    cpu: cpus()[0]?.model ?? "unknown", logicalCpus: cpus().length, samples,
    boundary: "real scheduler and application lifecycle; synthetic child queues, latency and pool",
    database: false, liveProvider: false, proofCpu: false, productionAcceptance: false, chainLabelsAreModels: true });
  let revisitMisses = 0, queueMisses = 0, openWindowMisses = 0, lateOpenCompletions = 0;
  for (const config of workloads) for (let sample = 1; sample <= samples; sample++) {
    const result = await measureGovernance(config);
    if (result.observationTargets.revisitMet === false) revisitMisses++;
    if (!result.observationTargets.queueWaitMet) queueMisses++;
    if (!result.openWindow.targetMet) openWindowMisses++;
    lateOpenCompletions += result.openWindow.lateCompletions;
    report({ sample, ...result });
  }
  report(await measureGovernanceDrain());
  report({ kind: "summary", workloads: workloads.length, samples, revisitMisses, queueMisses, openWindowMisses, lateOpenCompletions,
    acceptance: "scheduler-model-only", deploymentBudgetsAccepted: false });
  // Observation targets are exploratory, not pass/fail production SLAs. Invalid
  // input, overlap, ordering, lost work, early pool release or a run bound fail.
}
void main().catch(() => {
  console.error("Synthetic governance probe failed; no deployment acceptance");
  process.exitCode = 1;
});
