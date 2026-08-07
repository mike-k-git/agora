import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createRefreshCleanupService,
  type CleanupLogger,
} from "../../src/modules/auth/cleanup";
import type {
  AuthRepository,
  RefreshCleanupSummary,
} from "../../src/modules/auth/repository";

interface FakeAuthRepository {
  deleteExpiredRefreshFamilies: AuthRepository["deleteExpiredRefreshFamilies"];
  calls: RefreshCleanupSummary[];
}

function createFakeRepository(
  batches: RefreshCleanupSummary[],
): FakeAuthRepository {
  const calls: RefreshCleanupSummary[] = [];

  return {
    calls,
    deleteExpiredRefreshFamilies: () => {
      const batch =
        batches.length > 0
          ? (batches.shift() as RefreshCleanupSummary)
          : { processedFamilies: 0, deletedFamilies: 0, deletedGenerations: 0 };
      calls.push(batch);
      return Promise.resolve(batch);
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

test("a full batch that deleted nothing terminates the pass instead of re-selecting forever", async () => {
  const repository = createFakeRepository([
    {
      processedFamilies: 100,
      deletedFamilies: 0,
      deletedGenerations: 0,
    },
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

  assert.equal(repository.calls.length, 1);
});

test("a pass drains full deletion batches until the candidate set is exhausted", async () => {
  const repository = createFakeRepository([
    {
      processedFamilies: 100,
      deletedFamilies: 100,
      deletedGenerations: 200,
    },
    {
      processedFamilies: 100,
      deletedFamilies: 100,
      deletedGenerations: 200,
    },
    {
      processedFamilies: 10,
      deletedFamilies: 10,
      deletedGenerations: 20,
    },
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

  assert.equal(repository.calls.length, 3);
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
          processedFamilies: 0,
          deletedFamilies: 0,
          deletedGenerations: 0,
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
  const repository = createFakeRepository([
    {
      processedFamilies: 0,
      deletedFamilies: 0,
      deletedGenerations: 0,
    },
  ]);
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
  assert.equal(repository.calls.length, 1);
});
