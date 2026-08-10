import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createRefreshCleanupService,
  type CleanupLogger,
} from "../../src/modules/auth/cleanup";
import type {
  AuthRepository,
  RefreshCleanupFailure,
  RefreshCleanupSummary,
} from "../../src/modules/auth/repository";

interface FakeRepository {
  deleteExpiredRefreshFamilies: AuthRepository["deleteExpiredRefreshFamilies"];
  calls: Array<{ batchSize: number; after?: string }>;
}

const emptySummary: RefreshCleanupSummary = {
  processedFamilies: 0,
  deletedFamilies: 0,
  deletedGenerations: 0,
  busyFamilies: 0,
  failedFamilies: 0,
};

function summary(
  processed: number,
  deleted = 0,
  failed = 0,
  deletedGenerations = 0,
  busy = 0,
): RefreshCleanupSummary {
  return {
    processedFamilies: processed,
    deletedFamilies: deleted,
    deletedGenerations,
    busyFamilies: busy,
    failedFamilies: failed,
  };
}

function createFakeRepository(
  plan: Array<RefreshCleanupSummary>,
  failurePlan: RefreshCleanupFailure[][] = [],
): FakeRepository {
  const calls: Array<{ batchSize: number; after?: string }> = [];

  return {
    calls,
    deleteExpiredRefreshFamilies: (input) => {
      calls.push(
        input.after === undefined
          ? { batchSize: input.batchSize }
          : { batchSize: input.batchSize, after: input.after },
      );
      const batch = plan.shift() ?? emptySummary;

      return Promise.resolve({
        summary: batch,
        failures: failurePlan.shift() ?? [],
        lastFamilyId:
          batch.processedFamilies > 0 ? `cursor-${calls.length}` : null,
      });
    },
  };
}

function createSilentLogger(): CleanupLogger {
  return {
    info: () => {},
    error: () => {},
  };
}

function asAuthRepository(repository: unknown): AuthRepository {
  return repository as AuthRepository;
}

test("a pass drains full batches and advances the keyset cursor until the candidate set is exhausted", async () => {
  const repository = createFakeRepository([
    summary(100, 100, 0, 200),
    summary(100, 100, 0, 200),
    summary(10, 10, 0, 20),
  ]);
  const service = createRefreshCleanupService({
    repository: asAuthRepository(repository),
    intervalSeconds: 3_600,
    batchSize: 100,
    enabled: true,
    logger: createSilentLogger(),
  });

  service.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await service.stop();

  assert.deepEqual(repository.calls, [
    { batchSize: 100 },
    { batchSize: 100, after: "cursor-1" },
    { batchSize: 100, after: "cursor-2" },
  ]);
});

test("a full batch of failed families does not stall the pass", async () => {
  const repository = createFakeRepository([
    summary(100, 0, 100),
    summary(100, 0, 100),
    summary(10, 0, 10),
  ]);
  const service = createRefreshCleanupService({
    repository: asAuthRepository(repository),
    intervalSeconds: 3_600,
    batchSize: 100,
    enabled: true,
    logger: createSilentLogger(),
  });

  service.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await service.stop();

  assert.deepEqual(repository.calls, [
    { batchSize: 100 },
    { batchSize: 100, after: "cursor-1" },
    { batchSize: 100, after: "cursor-2" },
  ]);
});

test("busy and failed families are aggregated and reported in the pass summary", async () => {
  let logged: { object: unknown; message: string } | undefined;
  const repository = createFakeRepository([
    summary(100, 90, 4, 180, 6),
    summary(10, 8, 1, 16, 1),
  ]);
  const service = createRefreshCleanupService({
    repository: asAuthRepository(repository),
    intervalSeconds: 3_600,
    batchSize: 100,
    enabled: true,
    logger: {
      info: (object, message) => {
        logged = { object, message };
      },
      error: () => {},
    },
  });

  service.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await service.stop();

  assert.deepEqual(logged, {
    object: {
      processedFamilies: 110,
      deletedFamilies: 98,
      deletedGenerations: 196,
      busyFamilies: 7,
      failedFamilies: 5,
    },
    message: "Refresh-family cleanup pass completed",
  });
});

test("actual family failures log only sanitized metadata", async () => {
  const errors: Array<{ object: object; message: string }> = [];
  const repository = createFakeRepository(
    [summary(1, 0, 1)],
    [
      [
        {
          errorType: "PrismaClientKnownRequestError",
          errorCode: "P0001",
        },
      ],
    ],
  );
  const service = createRefreshCleanupService({
    repository: asAuthRepository(repository),
    intervalSeconds: 3_600,
    batchSize: 100,
    enabled: true,
    logger: {
      info: () => {},
      error: (object, message) => {
        errors.push({ object, message });
      },
    },
  });

  service.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await service.stop();

  assert.deepEqual(errors, [
    {
      object: {
        errorType: "PrismaClientKnownRequestError",
        errorCode: "P0001",
      },
      message: "Refresh-family cleanup transaction failed",
    },
  ]);
});

test("stop() does not hang on an in-flight pass that never finishes", async () => {
  const service = createRefreshCleanupService({
    repository: asAuthRepository({
      deleteExpiredRefreshFamilies: () => new Promise(() => {}),
    }),
    intervalSeconds: 3_600,
    batchSize: 100,
    enabled: true,
    logger: createSilentLogger(),
    stopTimeoutMs: 20,
  });

  service.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const started = Date.now();
  await service.stop();

  assert.ok(Date.now() - started < 1_000);
});

test("starting twice does not schedule a second interval", async () => {
  let passResolve: (() => void) | undefined;
  let calls = 0;

  const service = createRefreshCleanupService({
    repository: asAuthRepository({
      deleteExpiredRefreshFamilies: () => {
        calls += 1;

        if (calls === 1) {
          return new Promise<void>((resolve) => {
            passResolve = () => {
              resolve();
            };
          });
        }

        return Promise.resolve({
          summary: emptySummary,
          failures: [],
          lastFamilyId: null,
        });
      },
    }),
    intervalSeconds: 0.05,
    batchSize: 100,
    enabled: true,
    logger: createSilentLogger(),
  });

  service.start();
  service.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  passResolve?.();

  await new Promise((resolve) => setTimeout(resolve, 200));
  await service.stop();

  // A single interval at 50ms fires about 5 times in the wait window; a
  // second interval would roughly double that.
  assert.ok(calls >= 3, `expected the timer to fire, got ${calls} calls`);
  assert.ok(calls < 10, `expected one interval, got ${calls} calls`);
});

test("an empty pass logs nothing", async () => {
  let infoCalls = 0;
  const repository = createFakeRepository([emptySummary]);
  const service = createRefreshCleanupService({
    repository: asAuthRepository(repository),
    intervalSeconds: 3_600,
    batchSize: 100,
    enabled: true,
    logger: {
      info: () => {
        infoCalls += 1;
      },
      error: () => {},
    },
  });

  service.start();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await service.stop();

  assert.equal(infoCalls, 0);
  assert.deepEqual(repository.calls, [{ batchSize: 100 }]);
});
