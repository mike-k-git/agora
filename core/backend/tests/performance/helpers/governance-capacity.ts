import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { createApplicationLifecycle } from "../../../src/application-lifecycle";
import { createGovernanceRoutine } from "../../../src/modules/motions/governance-routine";

export const phases = ["prepareOpen", "deliverOpen", "prepareClose", "deliverSeal", "finalizeResults"] as const;
type Phase = typeof phases[number];
const integer = (min: number, max: number) => z.number().int().min(min).max(max);
export const workloadSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
  chain: z.enum(["anvil", "fuji"]),
  itemsPerPhase: integer(1, 500), pageSize: integer(1, 100),
  openPageSize: integer(1, 100), sealPageSize: integer(1, 100), resultPageSize: integer(1, 100),
  cadenceMs: integer(1, 86_400_000), timeScale: integer(1, 1000),
  openDelayMs: integer(0, 120_000), sealDelayMs: integer(0, 120_000),
  tallyDelayMs: integer(0, 120_000), proofDelayMs: integer(0, 120_000),
  votingWindowMs: integer(1_800_000, 604_800_000), openWindowTargetBps: integer(1, 10_000),
  revisitTargetMs: integer(1, 604_800_000), queueWaitTargetMs: integer(1, 604_800_000),
  // Only this wait is wall time; workload delays, cadence and outputs are model time.
  maxRunMs: integer(50, 60_000),
}).refine((value) => value.cadenceMs % value.timeScale === 0, "Cadence must scale to whole wall milliseconds")
  .refine((value) => Math.max(value.openDelayMs, value.sealDelayMs, value.tallyDelayMs + value.proofDelayMs)
    / value.timeScale <= 1000, "Each synthetic operation must fit one wall second");
export type Workload = z.infer<typeof workloadSchema>;
const round = (value: number) => Math.round(value * 100) / 100;
const logger = { error() {} };

function syntheticServices(work: (phase: Phase) => Promise<number>, stop: () => Promise<void>): Parameters<typeof createGovernanceRoutine>[0]["services"] {
  return {
    prepareOpen: { async runOnce() { const n = await work("prepareOpen"); return { scanned: n, created: n, existing: 0, skipped: 0, failed: 0 }; }, stop },
    deliverOpen: { async runOnce() { const n = await work("deliverOpen"); return { claimed: n, delivered: n, pending: 0, blocked: 0, cancelled: 0, leaseLost: 0 }; }, stop },
    prepareClose: { async runOnce() { const n = await work("prepareClose"); return { scanned: n, created: n, existing: 0, notReady: 0, operatorRequired: 0, failed: 0 }; }, async stop() { await stop(); return "drained"; } },
    deliverSeal: { async runOnce() { const n = await work("deliverSeal"); return { scanned: n, claimed: n, skipped: 0, dispatchRefused: 0, acknowledged: n, retryScheduled: 0, held: 0, localHeld: 0, notApplied: 0, interruptedBeforeSend: 0 }; }, async stop() { await stop(); return "drained"; } },
    finalizeResults: { async runOnce() { const n = await work("finalizeResults"); return { scanned: n, stored: n, replay: 0, alreadyFinalized: 0, pending: 0, unavailable: 0, rejected: 0, operator: 0, stopped: 0, failed: 0 }; }, async stop() { await stop(); return "drained"; } },
  };
}

/** Completion includes queue + request time. Exactly at close is too late. */
export function observeOpenCompletion(completionMs: number, votingWindowMs: number, targetBps: number) {
  assert.ok(Number.isFinite(completionMs) && completionMs >= 0);
  assert.ok(Number.isFinite(votingWindowMs) && votingWindowMs > 0);
  assert.ok(Number.isInteger(targetBps) && targetBps >= 1 && targetBps <= 10_000);
  return { usedPercent: round(completionMs / votingWindowMs * 100),
    beforeClose: completionMs < votingWindowMs,
    withinTarget: completionMs * 10_000 <= votingWindowMs * targetBps };
}

/** Real scheduler; synthetic independent stage queues, NOT real child services,
 * persistence, provider I/O or proof CPU. No runtime configuration is consumed.
 */
export async function measureGovernance(input: unknown) {
  const config = workloadSchema.parse(input);
  const wallStarted = performance.now();
  const now = () => performance.now() * config.timeScale;
  const started = now();
  const metrics = Object.fromEntries(phases.map((phase) => [phase, {
    visits: 0, processed: 0, remaining: config.itemsPerPhase, maxItemsPerVisit: 0,
    maxRevisitMs: 0, maxQueueWaitMs: 0, maxPhaseMs: 0, configuredItemDelayMs: 0,
  }])) as Record<Phase, {
    visits: number; processed: number; remaining: number; maxItemsPerVisit: number;
    maxRevisitMs: number; maxQueueWaitMs: number; maxPhaseMs: number; configuredItemDelayMs: number;
  }>;
  const requests: Record<"deliverOpen" | "deliverSeal", Array<{
    ordinal: number; configuredDelayMs: number; queueWaitMs: number;
    durationMs: number; completionMs: number;
  }>> = { deliverOpen: [], deliverSeal: [] };
  const openCompletions: ReturnType<typeof observeOpenCompletion>[] = [];
  const lastVisit = new Map<Phase, number>();
  const sweepDurationsMs: number[] = [];
  let active = 0, maxActive = 0, expectedPhase = 0, sweepStart = started;
  let stopped = false, disconnected = false;
  const finished = Promise.withResolvers<void>();
  const failure = Promise.withResolvers<never>();
  // Attach immediately; a phase can fail before the main waiter is registered.
  void failure.promise.catch(() => {});
  async function work(phase: Phase): Promise<number> {
    const began = now(), metric = metrics[phase];
    active++; maxActive = Math.max(maxActive, active);
    try {
      assert.equal(disconnected, false, "work touched a released pool boundary");
      assert.equal(active, 1, "phase work overlapped");
      assert.equal(phase, phases[expectedPhase], "phase order or single-flight broken");
      expectedPhase = (expectedPhase + 1) % phases.length;
      if (phase === "prepareOpen") sweepStart = began;
      const previous = lastVisit.get(phase);
      if (previous !== undefined) metric.maxRevisitMs = Math.max(metric.maxRevisitMs, began - previous);
      lastVisit.set(phase, began); metric.visits++;
      const quota = phase === "deliverOpen" ? config.openPageSize : phase === "deliverSeal" ? config.sealPageSize
        : phase === "finalizeResults" ? config.resultPageSize : config.pageSize;
      const count = Math.min(quota, metric.remaining);
      let completed = 0;
      for (; completed < count && !stopped; completed++) {
        // Every item was queued at the same synthetic arrival time. This is
        // backlog wait, distinct from the interval between phase visits.
        metric.maxQueueWaitMs = Math.max(metric.maxQueueWaitMs, now() - started);
        const latency = phase === "deliverOpen" ? config.openDelayMs : phase === "deliverSeal" ? config.sealDelayMs
          : phase === "finalizeResults" ? config.tallyDelayMs + config.proofDelayMs : 0;
        metric.configuredItemDelayMs = latency;
        const requestStarted = now();
        if (latency > 0) await delay(latency / config.timeScale);
        const completion = now();
        if (phase === "deliverOpen" || phase === "deliverSeal") {
          requests[phase].push({ ordinal: metric.processed + 1, configuredDelayMs: latency,
            queueWaitMs: round(requestStarted - started), durationMs: round(completion - requestStarted),
            completionMs: round(completion - started) });
          if (phase === "deliverOpen") openCompletions.push(observeOpenCompletion(
            completion - started, config.votingWindowMs, config.openWindowTargetBps));
        }
        metric.processed++; metric.remaining--;
      }
      metric.maxItemsPerVisit = Math.max(metric.maxItemsPerVisit, completed);
      metric.maxPhaseMs = Math.max(metric.maxPhaseMs, now() - began);
      if (phase === "finalizeResults") {
        sweepDurationsMs.push(round(now() - sweepStart));
        if (phases.every((name) => metrics[name].remaining === 0)) finished.resolve();
      }
      return completed;
    } catch (error) { failure.reject(error); throw error; }
    finally { active--; }
  }
  const stop = async () => { stopped = true; };
  // These counters satisfy the actual routine's child interface only. They do
  // not establish real OPEN delivery, SEAL acknowledgement or stored results.
  const services = syntheticServices(work, stop);
  const routine = createGovernanceRoutine({ services, enabled: true, stopTimeoutMs: 10, logger });
  const application = createApplicationLifecycle({
    http: { async listen() {}, async close() {} }, logger,
    database: { async disconnect() { assert.equal(active, 0); disconnected = true; } },
    owners: [{ start() { routine.start(config.cadenceMs / config.timeScale); }, stop: routine.stop, drain: routine.drain }],
  });
  let watchdog: NodeJS.Timeout | undefined;
  try {
    await application.start();
    await Promise.race([finished.promise, failure.promise, new Promise<never>((_resolve, reject) => {
      watchdog = setTimeout(() => reject(new Error("Synthetic governance workload exceeded its run bound")), config.maxRunMs);
    })]);
    if (watchdog) clearTimeout(watchdog);
    assert.equal(await application.shutdown(), "closed");
    assert.equal(maxActive, 1);
    assert.ok(disconnected);
    for (const phase of phases) assert.equal(metrics[phase].processed, config.itemsPerPhase);
    const openClose = ["prepareOpen", "deliverOpen", "prepareClose"] as const;
    const revisitSamples = Math.min(...openClose.map((phase) => metrics[phase].visits)) - 1;
    const maxOpenCloseRevisitMs = Math.max(...openClose.map((phase) => metrics[phase].maxRevisitMs));
    const maxOpenCloseQueueWaitMs = Math.max(...openClose.map((phase) => metrics[phase].maxQueueWaitMs));
    return {
      kind: "scheduler-model", config, elapsedMs: round(now() - started),
      wallElapsedMs: round(performance.now() - wallStarted), requests,
      openWindow: { targetPercent: config.openWindowTargetBps / 100,
        maxUsedPercent: Math.max(...openCompletions.map((item) => item.usedPercent)),
        targetMet: openCompletions.every((item) => item.withinTarget),
        lateCompletions: openCompletions.filter((item) => !item.beforeClose).length,
        serialOpenLowerBoundMs: config.itemsPerPhase * config.openDelayMs,
        serialOpenLowerBoundPercent: round(config.itemsPerPhase * config.openDelayMs / config.votingWindowMs * 100) },
      sweeps: sweepDurationsMs.length, sweepDurationsMs, maxConcurrentPhaseWork: maxActive,
      phases: Object.fromEntries(phases.map((phase) => [phase, Object.fromEntries(
        Object.entries(metrics[phase]).map(([key, value]) => [key, key.endsWith("Ms") ? round(value) : value]),
      )])),
      revisitSamples, maxOpenCloseRevisitMs: revisitSamples > 0 ? round(maxOpenCloseRevisitMs) : null, maxOpenCloseQueueWaitMs: round(maxOpenCloseQueueWaitMs),
      observationTargets: { revisitMet: revisitSamples > 0 ? maxOpenCloseRevisitMs <= config.revisitTargetMs : null, queueWaitMet: maxOpenCloseQueueWaitMs <= config.queueWaitTargetMs },
      admissionClosed: stopped, poolBoundaryReleased: disconnected,
    };
  } finally {
    if (watchdog) clearTimeout(watchdog);
    await application.shutdown();
  }
}


/** Controlled late-work boundary: a synthetic pool, never a real DB close. */
export async function measureGovernanceDrain() {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const visits: Phase[] = [];
  let signals = 0, active = false, released = false;
  const routine = createGovernanceRoutine({
    enabled: true, stopTimeoutMs: 10, logger,
    services: syntheticServices(async (phase) => {
      visits.push(phase); active = true; entered.resolve();
      try { await release.promise; assert.equal(released, false); return 1; }
      finally { active = false; }
    }, async () => { signals++; }),
  });
  const application = createApplicationLifecycle({
    http: { async listen() {}, async close() {} }, logger,
    owners: [{ start() { routine.start(1); }, stop: routine.stop, drain: routine.drain }],
    database: { async disconnect() { assert.equal(active, false); released = true; } },
  });
  let stopping: ReturnType<typeof application.shutdown> | undefined;
  try {
    await application.start(); await entered.promise;
    const first = routine.runOnce(), second = routine.runOnce();
    assert.equal(first, second, "busy passes must coalesce");
    const began = performance.now();
    stopping = application.shutdown();
    assert.equal(signals, phases.length, "all children must be signalled synchronously");
    const outcome = await routine.stop();
    const stopWaitMs = round(performance.now() - began);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(outcome, "timed-out");
    assert.equal(released, false, "stop timeout released the pool boundary");
    assert.equal(active, true);
    const allowed = performance.now(); release.resolve();
    assert.equal(await stopping, "closed");
    assert.equal(await routine.drain(), "settled");
    await first;
    assert.equal(released, true);
    assert.deepEqual(visits, ["prepareOpen"], "stop admitted a later phase");
    routine.start(1);
    const after = await routine.runOnce();
    assert.ok(phases.every((phase) => after[phase].kind === "not-run"));
    return { kind: "synthetic-drain", stopOutcome: outcome, stopWaitMs,
      drainAfterReleaseMs: round(performance.now() - allowed), signalledChildren: signals,
      visits, poolHeldPastStopWait: true, noWorkAfterStop: true };
  } finally {
    release.resolve(); await routine.drain(); await (stopping ?? application.shutdown());
  }
}
