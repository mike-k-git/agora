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

interface LoggedMessage {
  object: unknown;
  message: string;
}

function createRecordingLogger(messages: LoggedMessage[]): CleanupLogger {
  return {
    info(object, message) {
      messages.push({ object, message });
    },
    error(object, message) {
      messages.push({ object, message });
    },
  };
}

function createFakeRepository(
  plan: Array<RefreshCleanupSummary | "deferred">,
): {
  repository: AuthRepository;
  resolveDeferred(): void;
  calls: Array<{ batchSize: number; after?: string }>;
} {
  const calls: Array<{ batchSize: number; after?: string }> = [];
  let deferredResolver: () => void = () => {};
  const emptySummary: RefreshCleanupSummary = {
    processedFamilies: 0,
    deletedFamilies: 0,
    deletedGenerations: 0,
    busyFamilies: 0,
    failedFamilies: 0,
  };

  const repository: AuthRepository = {
    async updateNameParts() { throw new Error("Not used by this test"); },
    async eraseAccount() {
      throw new Error("Not part of the cleanup contract");
    },
    async findAccountErasureCredentials() {
      throw new Error("Not part of the cleanup contract");
    },
    async createPasswordUser() {
      throw new Error("Not part of the cleanup contract");
    },
    async createRefreshSession() {
      throw new Error("Not part of the cleanup contract");
    },
    async findCredentialsByEmail() {
      throw new Error("Not part of the cleanup contract");
    },
    async findPublicUserById() {
      throw new Error("Not part of the cleanup contract");
    },
    async findUserOrganizationAccess() {
      throw new Error("Not part of the cleanup contract");
    },
    async rotateRefreshSession() {
      throw new Error("Not part of the cleanup contract");
    },
    async revokeRefreshFamily() {
      throw new Error("Not part of the cleanup contract");
    },
    async deleteExpiredRefreshFamilies(input) {
      calls.push(
        input.after === undefined
          ? { batchSize: input.batchSize }
          : { batchSize: input.batchSize, after: input.after },
      );

      const entry = plan.shift() ?? emptySummary;

      if (entry === "deferred") {
        await new Promise<void>((resolve) => {
          deferredResolver = resolve;
        });
        return { summary: emptySummary, failures: [], lastFamilyId: null };
      }

      return {
        summary: entry,
        failures: [],
        lastFamilyId:
          entry.processedFamilies > 0 ? `cursor-${calls.length}` : null,
      };
    },
  };

  return {
    repository,
    resolveDeferred() {
      deferredResolver();
    },
    calls,
  };
}

function fullBatch(batchSize: number): RefreshCleanupSummary {
  return {
    processedFamilies: batchSize,
    deletedFamilies: batchSize,
    deletedGenerations: batchSize,
    busyFamilies: 0,
    failedFamilies: 0,
  };
}

async function waitForMessages(
  messages: LoggedMessage[],
  expectedCount: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (messages.length >= expectedCount) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(`Expected ${expectedCount} logged cleanup messages`);
}

test("cleanup drains all full batches and stops after a short batch", async () => {
  const messages: LoggedMessage[] = [];
  const logger = createRecordingLogger(messages);
  const { repository, calls } = createFakeRepository([
    fullBatch(2),
    fullBatch(2),
    {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 0,
    },
  ]);
  const cleanup = createRefreshCleanupService({
    repository,
    intervalSeconds: 3600,
    batchSize: 2,
    enabled: true,
    logger,
  });

  try {
    cleanup.start();
    await waitForMessages(messages, 1);

    assert.deepEqual(calls, [
      { batchSize: 2 },
      { batchSize: 2, after: "cursor-1" },
      { batchSize: 2, after: "cursor-2" },
    ]);
    assert.deepEqual(messages[0], {
      object: {
        processedFamilies: 5,
        deletedFamilies: 5,
        deletedGenerations: 5,
        busyFamilies: 0,
        failedFamilies: 0,
      },
      message: "Refresh-family cleanup pass completed",
    });
  } finally {
    await cleanup.stop();
  }
});

test("disabled cleanup never runs", async () => {
  const messages: LoggedMessage[] = [];
  const logger = createRecordingLogger(messages);
  const { repository } = createFakeRepository([fullBatch(2)]);
  const cleanup = createRefreshCleanupService({
    repository,
    intervalSeconds: 1,
    batchSize: 2,
    enabled: false,
    logger,
  });

  cleanup.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await cleanup.stop();

  assert.equal(messages.length, 0);
});

test("stop waits for an in-flight pass", async () => {
  const messages: LoggedMessage[] = [];
  const logger = createRecordingLogger(messages);
  const { repository, resolveDeferred, calls } = createFakeRepository([
    "deferred",
  ]);
  const cleanup = createRefreshCleanupService({
    repository,
    intervalSeconds: 3600,
    batchSize: 2,
    enabled: true,
    logger,
  });

  cleanup.start();

  for (let attempt = 0; attempt < 100 && calls.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(calls.length, 1);

  let stopped = false;
  const stopPromise = cleanup.stop().then(() => {
    stopped = true;
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(stopped, false);
  resolveDeferred();
  await stopPromise;
  assert.equal(stopped, true);
});

test("a failed pass is logged as an error", async () => {
  const messages: LoggedMessage[] = [];
  const logger = createRecordingLogger(messages);
  const failingRepository = {
    async deleteExpiredRefreshFamilies() {
      throw new TypeError("postgresql://user:secret@database/internal");
    },
  } as unknown as AuthRepository;
  const cleanup = createRefreshCleanupService({
    repository: failingRepository,
    intervalSeconds: 3600,
    batchSize: 2,
    enabled: true,
    logger,
  });

  try {
    cleanup.start();
    await waitForMessages(messages, 1);

    assert.equal(messages[0].message, "Refresh-family cleanup pass failed");
    assert.deepEqual(messages[0].object, { errorType: "TypeError" });
    assert.equal(JSON.stringify(messages[0]).includes("secret"), false);
  } finally {
    await cleanup.stop();
  }
});
