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
}

export function createRefreshCleanupService({
  repository,
  now = () => new Date(),
  intervalSeconds,
  batchSize,
  enabled,
  logger,
}: RefreshCleanupDependencies): RefreshCleanupService {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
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

      if (batch.processedFamilies < batchSize) {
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
      if (stopped || !enabled) {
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

      await running;
    },
  };
}
