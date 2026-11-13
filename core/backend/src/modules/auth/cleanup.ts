import {
  getRefreshCleanupFailure,
  type AuthRepository,
  type RefreshCleanupSummary,
} from "./repository";

export interface RefreshCleanupService {
  start(): void;
  stop(): Promise<void>;
  /** Stop admission and retain actual work after the bounded stop wait. */
  drain(): Promise<void>;
}

export interface CleanupLogger {
  info(obj: object, message: string): void;
  error(obj: object, message: string): void;
}

interface RefreshCleanupDependencies {
  repository: AuthRepository;
  now?: () => Date;
  intervalSeconds: number;
  batchSize: number;
  enabled: boolean;
  logger: CleanupLogger;
  stopTimeoutMs?: number;
}

const DEFAULT_STOP_TIMEOUT_MS = 30_000;

export function createRefreshCleanupService({
  repository,
  now = () => new Date(),
  intervalSeconds,
  batchSize,
  enabled,
  logger,
  stopTimeoutMs = DEFAULT_STOP_TIMEOUT_MS,
}: RefreshCleanupDependencies): RefreshCleanupService {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopTimer: NodeJS.Timeout | undefined;
  let stopped = false;

  async function runOnce(): Promise<RefreshCleanupSummary> {
    let summary: RefreshCleanupSummary = {
      processedFamilies: 0,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 0,
      failedFamilies: 0,
    };
    // Each batch starts after the last family of the previous batch, so a
    // full batch of undeleted or failed families cannot be re-selected
    // within the same pass. A new pass restarts from the beginning.
    let after: string | undefined;

    while (!stopped) {
      const result = await repository.deleteExpiredRefreshFamilies({
        batchSize,
        now: now(),
        after,
      });

      summary = {
        processedFamilies: summary.processedFamilies +
          result.summary.processedFamilies,
        deletedFamilies: summary.deletedFamilies +
          result.summary.deletedFamilies,
        deletedGenerations: summary.deletedGenerations +
          result.summary.deletedGenerations,
        busyFamilies: summary.busyFamilies + result.summary.busyFamilies,
        failedFamilies: summary.failedFamilies + result.summary.failedFamilies,
      };

      for (const failure of result.failures) {
        logger.error(failure, "Refresh-family cleanup transaction failed");
      }

      // A short batch means the keyset walk has reached the end of the
      // candidate set.
      if (result.summary.processedFamilies < batchSize) {
        break;
      }

      after = result.lastFamilyId ?? undefined;
    }

    return summary;
  }

  function tick(): void {
    if (running !== undefined || stopped) {
      return;
    }

    running = runOnce()
      .then((summary) => {
        if (
          summary.processedFamilies > 0 ||
          summary.deletedFamilies > 0 ||
          summary.busyFamilies > 0 ||
          summary.failedFamilies > 0
        ) {
          logger.info(summary, "Refresh-family cleanup pass completed");
        }
      })
      .catch((error: unknown) => {
        logger.error(
          getRefreshCleanupFailure(error),
          "Refresh-family cleanup pass failed",
        );
      })
      .finally(() => {
        running = undefined;
      });
  }

  async function stopOnce(): Promise<void> {
    stopped = true;

    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }

    if (running === undefined) {
      return;
    }

    // Bound this stop wait when a database lock delays the pass. The
    // application must still await drain() before releasing the pool.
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
        "Refresh-family cleanup pass did not finish in time; actual drain still required",
      );
    }
  }
  let stopping: Promise<void> | undefined;
  function stop(): Promise<void> {
    return stopping ??= stopOnce();
  }

  return {
    start() {
      if (stopped || !enabled || timer !== undefined) {
        return;
      }

      tick();

      timer = setInterval(() => {
        tick();
      }, intervalSeconds * 1_000);
    },
    stop,
    async drain(): Promise<void> {
      const bounded = stop();
      // Capture before a completion can clear running. The stop wait is not
      // evidence that an admitted transaction/remote request has completed.
      const pass = running;
      await Promise.all([bounded, pass]);
    },
  };
}
