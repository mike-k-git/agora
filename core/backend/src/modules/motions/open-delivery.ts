import { getSafeErrorMetadata } from "../../middleware/log-safety";
import { USER_LIFECYCLE_TRANSACTION_OPTIONS } from "../auth/user-lifecycle";
import type { MotionOpenDeliveryRepository } from "./delivery-repository";
import type { MotionOpenResult, VmsOpenClient } from "./vms-open-client";

export interface OpenDeliverySummary {
  claimed: number;
  delivered: number;
  pending: number;
  blocked: number;
  cancelled: number;
  leaseLost: number;
}

interface OpenDeliveryDependencies {
  repository: MotionOpenDeliveryRepository;
  client: VmsOpenClient;
  logger: { info(object: object, message: string): void; error(object: object, message: string): void };
  enabled?: boolean;
  intervalSeconds?: number;
  batchSize?: number;
  leaseSeconds?: number;
  maxBackoffSeconds?: number;
  random?: () => number;
  stopTimeoutMs?: number;
}

const empty = (): OpenDeliverySummary => ({ claimed: 0, delivered: 0, pending: 0, blocked: 0, cancelled: 0, leaseLost: 0 });

// Deliberately not constructed by index.ts: activation is a separate integration
// slice after owner review and acceptance checks. Disabled is the default here.
export function createOpenDeliveryService({
  repository, client, logger, enabled = false, intervalSeconds = 30,
  batchSize = 10, leaseSeconds = 120, maxBackoffSeconds = 3_600,
  random = Math.random, stopTimeoutMs = 30_000,
}: OpenDeliveryDependencies) {
  const minimumRemainingSeconds = Math.ceil((
    client.requestTimeoutMs + USER_LIFECYCLE_TRANSACTION_OPTIONS.maxWait +
    USER_LIFECYCLE_TRANSACTION_OPTIONS.timeout + 5_000
  ) / 1_000);
  for (const duration of [intervalSeconds, leaseSeconds, maxBackoffSeconds]) {
    if (!Number.isSafeInteger(duration) || duration < 1 || duration > 86_400) throw new Error("Invalid OPEN worker duration");
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100 ||
      !Number.isSafeInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 300_000 ||
      !Number.isSafeInteger(client.requestTimeoutMs) || client.requestTimeoutMs < 1 ||
      leaseSeconds <= minimumRemainingSeconds) {
    throw new Error("OPEN worker requires bounded capacity and a lease covering HTTP plus completion margin");
  }
  let stopped = false;
  let running: Promise<OpenDeliverySummary> | undefined;
  let timer: NodeJS.Timeout | undefined;

  function backoff(attemptCount: number): number {
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample > 1) throw new Error("Invalid OPEN backoff sample");
    const ceiling = Math.min(maxBackoffSeconds, intervalSeconds * 2 ** Math.min(Math.max(0, attemptCount - 1), 16));
    return Math.max(1, Math.ceil(ceiling * (0.5 + 0.5 * sample)));
  }

  async function pass(): Promise<OpenDeliverySummary> {
    const summary = empty();
    for (let slot = 0; slot < batchSize && !stopped; slot += 1) {
      const [claim] = await repository.claimPending(1, leaseSeconds);
      if (claim === undefined) break;
      summary.claimed += 1;
      const snapshot = await repository.getSnapshot(claim);
      if (stopped) break;
      if (!(await repository.beginDispatch(claim, minimumRemainingSeconds))) {
        summary.leaseLost += 1;
        continue;
      }
      // Dispatch permission can wait on DB locks. Stop may have arrived while
      // awaiting it; retain the durable attempt phase without starting HTTP.
      if (stopped) break;
      let result: MotionOpenResult;
      if (snapshot === null) {
        result = { kind: "operator", errorCode: "missing_open_snapshot" };
      } else {
        try { result = await client.open(snapshot); }
        catch { result = { kind: "operator", errorCode: "open_delivery_failure" }; }
      }
      const completion = await repository.applyResult(claim, result,
        result.kind === "retry" || result.kind === "retry-or-cancel" ? backoff(claim.attemptCount) : 1);
      if (!completion.applied) { summary.leaseLost += 1; continue; }
      if (completion.kind === "retry") summary.pending += 1;
      else summary[completion.kind] += 1;
      if (completion.errorCode !== undefined) {
        logger.error({ commandId: claim.commandId, errorCode: completion.errorCode }, "Motion OPEN delivery outcome");
      }
    }
    if (summary.claimed > 0) logger.info(summary, "Motion OPEN delivery pass completed");
    return summary;
  }

  function runOnce(): Promise<OpenDeliverySummary> {
    if (!enabled || stopped) return Promise.resolve(empty());
    if (running !== undefined) return running;
    // Set single-flight state before invoking dependencies, including reentrant
    // manual callers. A failed persistence operation remains durable for takeover.
    const current = Promise.resolve().then(pass).finally(() => {
      if (running === current) running = undefined;
    });
    running = current;
    return current;
  }
  function tick(): void {
    if (running !== undefined || stopped) return;
    void runOnce().catch((error: unknown) => {
      logger.error(getSafeErrorMetadata(error), "Motion OPEN delivery pass failed");
    });
  }
  return {
    runOnce,
    start(): void {
      if (!enabled || stopped || timer !== undefined) return;
      tick(); timer = setInterval(tick, intervalSeconds * 1_000);
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer !== undefined) { clearInterval(timer); timer = undefined; }
      if (running === undefined) return;
      let timeout: NodeJS.Timeout | undefined;
      try {
        const outcome = await Promise.race([
          running.then(() => "finished" as const, () => "finished" as const),
          new Promise<"timeout">((resolve) => { timeout = setTimeout(() => resolve("timeout"), stopTimeoutMs); }),
        ]);
        if (outcome === "timeout") logger.info({ stopTimeoutMs }, "Motion OPEN shutdown reached its wait bound; attempt remains durable");
      } finally { if (timeout !== undefined) clearTimeout(timeout); }
    },
  };
}
