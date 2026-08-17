import type {
  AccountErasureDeliveryEvent,
  AccountErasureDeliveryRepository,
} from "./erasure-delivery-repository";
import type { ErasureDeliveryResult, VmsErasureClient } from "./vms-erasure-client";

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
  now?: () => Date;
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
  now = () => new Date(),
  enabled,
  stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
}: ErasureDeliveryDependencies) {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<ErasureDeliverySummary> | undefined;
  let stopTimer: NodeJS.Timeout | undefined;
  let stopped = false;

  async function runOnce(): Promise<ErasureDeliverySummary> {
    const current = now();
    const events = await repository.claimPending(
      batchSize,
      current,
      new Date(current.getTime() + leaseSeconds * 1_000),
    );
    const summary: ErasureDeliverySummary = {
      claimed: events.length,
      delivered: 0,
      duplicates: 0,
      blocked: 0,
      pending: 0,
      statusCounts: { pending: 0, delivered: 0, duplicate: 0, blocked: 0 },
    };

    for (const event of events) {
      let result: ErasureDeliveryResult;
      try {
        result = await client.deliver(event);
      } catch {
        result = { kind: "retry", errorCode: "delivery_failure" };
      }

      if (result.kind === "delivered") {
        await repository.markDelivered(event.eventId);
        summary.delivered += 1;
      } else if (result.kind === "duplicate") {
        await repository.markDuplicate(event.eventId);
        summary.duplicates += 1;
      } else if (result.kind === "blocked") {
        await repository.markBlocked(event.eventId, result.errorCode);
        summary.blocked += 1;
      } else {
        const nextAttemptAt = new Date(
          now().getTime() +
            backoffSeconds(
              event.attemptCount,
              intervalSeconds,
              maxBackoffSeconds,
            ) *
              1_000,
        );
        await repository.reschedule(
          event.eventId,
          nextAttemptAt,
          result.errorCode,
        );
        summary.pending += 1;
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

  function tick(): void {
    if (running !== undefined || stopped) return;

    running = runOnce().catch((error: unknown) => {
      logger.error(
        { errorType: error instanceof Error ? error.name : typeof error },
        "Account erasure delivery pass failed",
      );
      return {
        claimed: 0,
        delivered: 0,
        duplicates: 0,
        blocked: 0,
        pending: 0,
        statusCounts: { pending: 0, delivered: 0, duplicate: 0, blocked: 0 },
      };
    }).finally(() => {
      running = undefined;
    });
  }

  return {
    start(): void {
      if (stopped || !enabled || timer !== undefined) return;
      tick();
      timer = setInterval(tick, intervalSeconds * 1_000);
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      if (running === undefined) return;

      const pass = running;
      const timeout = new Promise<"timeout">((resolve) => {
        stopTimer = setTimeout(() => resolve("timeout"), stopTimeoutMs);
      });
      const outcome = await Promise.race([
        pass.then(() => "completed" as const),
        timeout,
      ]);
      if (stopTimer !== undefined) {
        clearTimeout(stopTimer);
        stopTimer = undefined;
      }
      if (outcome === "timeout") {
        logger.error(
          { timeoutMs: stopTimeoutMs },
          "Account erasure delivery pass did not finish in time; continuing shutdown",
        );
      }
    },
    runOnce,
    requeueTerminal(eventId: string): Promise<boolean> {
      return repository.requeueTerminal(eventId, now());
    },
  };
}
