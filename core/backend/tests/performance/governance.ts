import { cpus } from "node:os";
import { z } from "zod";
import { measureGovernance, measureGovernanceDrain, workloadSchema, type Workload } from "./helpers/governance-capacity";

const base = { cadenceMs: 10, providerDelayMs: 2, proofDelayMs: 0,
  revisitTargetMs: 250, queueWaitTargetMs: 5000, maxRunMs: 30_000 };
const defaults: Workload[] = [
  { ...base, name: "small", itemsPerPhase: 20, pageSize: 5, resultPageSize: 5 },
  { ...base, name: "backlog", itemsPerPhase: 100, pageSize: 10, resultPageSize: 10 },
  { ...base, name: "slow-proof", itemsPerPhase: 100, pageSize: 10, resultPageSize: 10, proofDelayMs: 20 },
  { ...base, name: "slow-proof-small-result-page", itemsPerPhase: 100, pageSize: 10, resultPageSize: 2, proofDelayMs: 20 },
  { ...base, name: "slow-proof-results-2-cadence-100", itemsPerPhase: 100, pageSize: 10, resultPageSize: 2, proofDelayMs: 20, cadenceMs: 100 },
  { ...base, name: "slow-provider", itemsPerPhase: 100, pageSize: 10, resultPageSize: 10, providerDelayMs: 10 },
];
const report = (value: object) => console.log(JSON.stringify(value));
async function main() {
  const workloads = z.array(workloadSchema).min(1).max(8).parse(process.env.CORE_GOVERNANCE_PROBE_WORKLOADS
    ? JSON.parse(process.env.CORE_GOVERNANCE_PROBE_WORKLOADS) : defaults);
  const samples = z.string().regex(/^[1-3]$/u).transform(Number).parse(process.env.CORE_GOVERNANCE_PROBE_SAMPLES ?? "2");
  report({ kind: "environment", node: process.version, architecture: process.arch,
    cpu: cpus()[0]?.model ?? "unknown", logicalCpus: cpus().length, samples,
    boundary: "real scheduler and application lifecycle; synthetic child queues, latency and pool",
    database: false, liveProvider: false, proofCpu: false, productionAcceptance: false });
  let revisitMisses = 0, queueMisses = 0;
  for (const config of workloads) for (let sample = 1; sample <= samples; sample++) {
    const result = await measureGovernance(config);
    if (result.observationTargets.revisitMet === false) revisitMisses++;
    if (!result.observationTargets.queueWaitMet) queueMisses++;
    report({ sample, ...result });
  }
  report(await measureGovernanceDrain());
  report({ kind: "summary", workloads: workloads.length, samples, revisitMisses, queueMisses,
    acceptance: "scheduler-model-only", deploymentBudgetsAccepted: false });
  // Observation targets are exploratory, not pass/fail production SLAs. Invalid
  // input, overlap, ordering, lost work, early pool release or a run bound fail.
}
void main().catch(() => {
  console.error("Synthetic governance probe failed; no deployment acceptance");
  process.exitCode = 1;
});
