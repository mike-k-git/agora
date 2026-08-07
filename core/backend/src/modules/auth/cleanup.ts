import type {
  AuthRepository,
  RefreshCleanupSummary,
} from "./repository";

export interface RefreshCleanupService {
  start(): void;
  stop(): Promise<void>;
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
    };

    for (;;) {
      const batch = await repository.deleteExpiredRefreshFamilies({
        batchSize,
        now: now(),
      });

      summary = {
        processedFamilies: summary.processedFamilies + batch.processedFamilies,
        deletedFamilies: summary.deletedFamilies + batch.deletedFamilies,
        deletedGenerations:
          summary.deletedGenerations + batch.deletedGenerations,
      };

      // A short batch means the candidate set is drained. A full batch that
      // deleted nothing means every remaining candidate is a family with a
      // future generation: those stay in the table until they expire, and
      // re-selecting them in this pass would loop on the same batch forever.
      if (
        batch.processedFamilies < batchSize ||
        batch.deletedFamilies === 0
      ) {
        break;
      }
    }

    return summary;
  }

  function tick(): void {
    if (running !== undefined || stopped) {
      return;
    }

    running = runOnce()
      .then((summary) => {
        if (summary.processedFamilies > 0 || summary.deletedFamilies > 0) {
          logger.info(summary, "Refresh-family cleanup pass completed");
        }
      })
      .catch((error: unknown) => {
        logger.error({ err: error }, "Refresh-family cleanup pass failed");
      })
      .finally(() => {
        running = undefined;
      });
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
    async stop() {
      stopped = true;

      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }

      if (running === undefined) {
        return;
      }

      // The in-flight pass may be blocked waiting for a database advisory
      // lock held by another connection. Do not let shutdown hang on it
      // forever.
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
          "Refresh-family cleanup pass did not finish in time; continuing shutdown",
        );
      }
    },
  };
}
