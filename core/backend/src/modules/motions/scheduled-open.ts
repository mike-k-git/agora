import { UserLifecycleTimeoutError } from "../auth/user-lifecycle";
import { InvalidFrozenRosterError, type ScheduledOpenRepository } from "./repository";

interface ScheduledOpenSummary {
  scanned: number;
  created: number;
  existing: number;
  skipped: number;
  failed: number;
}

interface ScheduledOpenDependencies {
  repository: ScheduledOpenRepository;
  logger: { info(object: object, message: string): void; error(object: object, message: string): void };
  enabled?: boolean;
  intervalSeconds?: number;
  batchSize?: number;
  stopTimeoutMs?: number;
}

const empty = (): ScheduledOpenSummary => ({ scanned: 0, created: 0, existing: 0, skipped: 0, failed: 0 });

// Candidate #189 preparation only. Neither index.ts nor buildApp constructs it.
// This service never sends HTTP or promotes a motion to OPEN.
export function createScheduledOpenService({
  repository, logger, enabled = false, intervalSeconds = 10, batchSize = 10, stopTimeoutMs = 30_000,
}: ScheduledOpenDependencies) {
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 86_400 ||
      !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100 ||
      !Number.isSafeInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 300_000) {
    throw new Error("Invalid scheduled OPEN capacity");
  }
  let stopped = false;
  let running: Promise<ScheduledOpenSummary> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let after: string | undefined;

  async function pass(): Promise<ScheduledOpenSummary> {
    const summary = empty();
    const ids = await repository.listDueOpenCandidates(batchSize, after);
    for (const motionId of ids) {
      if (stopped) break;
      summary.scanned += 1;
      try {
        summary[await repository.prepareScheduledOpen(motionId)] += 1;
      } catch (error) {
        summary.failed += 1;
        const errorCode = error instanceof UserLifecycleTimeoutError ? "preparation_busy"
          : error instanceof InvalidFrozenRosterError ? "invalid_roster" : "preparation_failed";
        logger.error({ motionId, errorCode }, "Scheduled OPEN preparation failed");
      }
      // Advance even after a failed item: invalid/busy records must not starve
      // later UUIDs. The next complete sweep retries them without durable flags.
      after = motionId;
    }
    if (ids.length < batchSize) after = undefined;
    if (summary.scanned > 0) logger.info(summary, "Scheduled OPEN preparation pass completed");
    return summary;
  }

  function runOnce(): Promise<ScheduledOpenSummary> {
    if (!enabled || stopped) return Promise.resolve(empty());
    if (running !== undefined) return running;
    const current = Promise.resolve().then(pass).finally(() => {
      if (running === current) running = undefined;
    });
    running = current;
    return current;
  }

  function tick(): void {
    if (running !== undefined || stopped) return;
    void runOnce().catch(() => logger.error(
      { errorCode: "discovery_failed" }, "Scheduled OPEN discovery failed",
    ));
  }

  return {
    runOnce,
    start(): void {
      if (!enabled || stopped || timer !== undefined) return;
      tick();
      timer = setInterval(tick, intervalSeconds * 1_000);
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
        if (outcome === "timeout") logger.info({ stopTimeoutMs }, "Scheduled OPEN shutdown reached its wait bound");
      } finally { if (timeout !== undefined) clearTimeout(timeout); }
    },
  };
}
