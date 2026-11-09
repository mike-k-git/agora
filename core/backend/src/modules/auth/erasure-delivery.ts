import { getSafeErrorMetadata } from "../../middleware/log-safety";
import type {
  AccountErasureDeliveryEvent,
  AccountErasureDeliveryRepository,
} from "./erasure-delivery-repository";
import type { ErasureDeliveryResult, VmsErasureClient } from "./vms-erasure-client";
import { erasureDispatchBudgetSeconds } from "./erasure-delivery-budget";

export interface ErasureDeliveryLogger {
  info(object: object, message: string): void;
  error(object: object, message: string): void;
}

export interface ErasureDeliverySummary {
  claimed: number;
  delivered: number;
  duplicates: number;
  blocked: number;
  pending: number;
  leaseLost: number;
  statusCounts: {
    pending: number;
    delivered: number;
    duplicate: number;
    blocked: number;
  };
}

export interface ErasureDeliveryService {
  start(): void;
  stop(): Promise<void>;
  /** Stop admission and retain actual work after the bounded stop wait. */
  drain(): Promise<void>;
  runOnce(): Promise<ErasureDeliverySummary>;
  requeueTerminal(eventId: string): Promise<boolean>;
}

interface ErasureDeliveryDependencies {
  repository: AccountErasureDeliveryRepository;
  client: VmsErasureClient;
  logger: ErasureDeliveryLogger;
  intervalSeconds: number;
  batchSize: number;
  leaseSeconds: number;
  maxBackoffSeconds: number;
  enabled: boolean;
  stopTimeoutMs?: number;
}

const DEFAULT_STOP_TIMEOUT_MS = 30_000;

function backoffSeconds(
  attemptCount: number,
  intervalSeconds: number,
  maxBackoffSeconds: number,
): number {
  return Math.min(
    maxBackoffSeconds,
    intervalSeconds * 2 ** Math.min(Math.max(attemptCount - 1, 0), 16),
  );
}

function errorCode(result: ErasureDeliveryResult): string | undefined {
  return result.kind === "retry" || result.kind === "blocked"
    ? result.errorCode
    : undefined;
}

export function createErasureDeliveryService({
  repository,
  client,
  logger,
  intervalSeconds,
  batchSize,
  leaseSeconds,
  maxBackoffSeconds,
  enabled,
  stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
}: ErasureDeliveryDependencies) {
  const minimumRemainingSeconds = erasureDispatchBudgetSeconds(client.requestTimeoutMs);
  for (const duration of [intervalSeconds, leaseSeconds, maxBackoffSeconds]) {
    if (!Number.isSafeInteger(duration) || duration < 1 || duration > 86_400) {
      throw new Error("Invalid erasure worker duration");
    }
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100 ||
      !Number.isSafeInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 300_000 ||
      leaseSeconds <= minimumRemainingSeconds) {
    throw new Error("Erasure worker requires bounded capacity and a lease covering HTTP plus completion margin");
  }
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<ErasureDeliverySummary> | undefined;
  let stopped = false;

  function emptySummary(): ErasureDeliverySummary {
    return {
      claimed: 0,
      delivered: 0,
      duplicates: 0,
      blocked: 0,
      pending: 0,
      leaseLost: 0,
      statusCounts: { pending: 0, delivered: 0, duplicate: 0, blocked: 0 },
    };
  }

  async function pass(): Promise<ErasureDeliverySummary> {
    const summary = emptySummary();

    for (let slot = 0; slot < batchSize && !stopped; slot += 1) {
      // Lease only the next runnable request, rather than pre-leasing an entire
      // sequential batch. Dispatch permission is checked immediately before use.
      const [event] = await repository.claimPending(1, leaseSeconds);
      if (event === undefined) break;
      summary.claimed += 1;
      if (stopped) break;
      if (!(await repository.beginDispatch(event, minimumRemainingSeconds))) {
        summary.leaseLost += 1;
        continue;
      }
      let result: ErasureDeliveryResult;
      try {
        result = await client.deliver(event);
      } catch {
        result = { kind: "blocked", errorCode: "delivery_failure" };
      }

      let applied: boolean;
      if (result.kind === "delivered") {
        applied = await repository.markDelivered(event);
        if (applied) summary.delivered += 1;
      } else if (result.kind === "blocked") {
        applied = await repository.markBlocked(event, result.errorCode);
        if (applied) summary.blocked += 1;
      } else {
        applied = await repository.reschedule(
          event,
          backoffSeconds(event.attemptCount, intervalSeconds, maxBackoffSeconds),
          result.errorCode,
        );
        if (applied) summary.pending += 1;
      }
      if (!applied) {
        summary.leaseLost += 1;
        logger.info({ eventId: event.eventId }, "Account erasure delivery lease lost");
        continue;
      }

      const code = errorCode(result);
      if (code !== undefined) {
        logger.error(
          { eventId: event.eventId, errorCode: code },
          "Account erasure delivery outcome",
        );
      }
    }

    summary.statusCounts = await repository.getStatusCounts();

    if (summary.claimed > 0 || Object.values(summary.statusCounts).some((count) => count > 0)) {
      logger.info(summary, "Account erasure delivery pass completed");
    }
    return summary;
  }

  function runOnce(): Promise<ErasureDeliverySummary> {
    if (!enabled || stopped) return Promise.resolve(emptySummary());
    if (running !== undefined) return running;
    const current = Promise.resolve().then(pass).finally(() => {
      if (running === current) running = undefined;
    });
    running = current;
    return current;
  }

  function tick(): void {
    if (running !== undefined || stopped) return;

    void runOnce().catch((error: unknown) => {
      logger.error(
        getSafeErrorMetadata(error),
        "Account erasure delivery pass failed",
      );
    });
  }

  async function stopOnce(): Promise<void> {
    stopped = true;
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    if (running === undefined) return;

    const pass = running;
    let stopTimer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      stopTimer = setTimeout(() => resolve("timeout"), stopTimeoutMs);
    });
    const outcome = await Promise.race([
      pass.then(() => "completed" as const, () => "completed" as const),
      timeout,
    ]);
    if (stopTimer !== undefined) {
      clearTimeout(stopTimer);
      stopTimer = undefined;
    }
    if (outcome === "timeout") {
      logger.error(
        { timeoutMs: stopTimeoutMs },
        "Account erasure delivery pass did not finish in time; actual drain still required",
      );
    }
  }
  let stopping: Promise<void> | undefined;
  function stop(): Promise<void> {
    return stopping ??= stopOnce();
  }

  return {
    start(): void {
      if (stopped || !enabled || timer !== undefined) return;
      tick();
      timer = setInterval(tick, intervalSeconds * 1_000);
    },
    stop,
    async drain(): Promise<void> {
      const bounded = stop();
      // Capture before a completion can clear running. The stop wait is not
      // evidence that an admitted transaction/remote request has completed.
      const pass = running;
      // A rejected pass is settled work, not a failed drain. Its caller/tick
      // still observes/logs the rejection; durable retry state remains intact.
      await Promise.all([bounded, pass?.catch(() => undefined)]);
    },
    runOnce,
    requeueTerminal(eventId: string): Promise<boolean> {
      return repository.requeueTerminal(eventId);
    },
  };
}
