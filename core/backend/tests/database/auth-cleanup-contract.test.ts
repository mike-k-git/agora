import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { createRefreshCleanupService } from "../../src/modules/auth/cleanup";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import {
  createAuthRepository,
  REFRESH_FAMILY_LOCK_NAME_PREFIX,
  type AuthRepository,
  type RefreshCleanupSummary,
} from "../../src/modules/auth/repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

async function createTestUser(
  database: DatabaseClient,
  now: Date,
): Promise<string> {
  const userId = randomUUID();
  await database.prisma.user.create({
    data: {
      id: userId,
      email: `cleanup-${userId}@example.com`,
      passwordHash: "$argon2id$test-fixture",
      createdAt: now,
      updatedAt: now,
    },
  });
  return userId;
}

async function deleteTestUser(
  database: DatabaseClient,
  userId: string,
): Promise<void> {
  await database.prisma.refreshToken.deleteMany({ where: { userId } });
  await database.prisma.user.deleteMany({ where: { id: userId } });
}

async function createTestRefreshSession(
  repository: AuthRepository,
  input: {
    userId: string;
    familyId: string;
    tokenHash: string;
    createdAt: Date;
    expiresAt: Date;
  },
): Promise<void> {
  const result = await repository.createRefreshSession({
    id: randomUUID(),
    ...input,
  });
  assert.equal(result, "created");
}

interface HeldFamilyLock {
  backendPid: number;
  done: Promise<void>;
  release: () => void;
}

async function holdRefreshFamilyLock(
  database: DatabaseClient,
  familyId: string,
): Promise<HeldFamilyLock> {
  const acquired = Promise.withResolvers<number>();
  const released = Promise.withResolvers<void>();
  const lockName = `${REFRESH_FAMILY_LOCK_NAME_PREFIX}${familyId}`;
  const done = database.prisma.$transaction(
    async (transaction) => {
      const [{ backendPid }] = await transaction.$queryRaw<
        Array<{ backendPid: number }>
      >`
        SELECT pg_backend_pid()::integer AS "backendPid"
        FROM pg_advisory_xact_lock(
          hashtextextended(${lockName}::text, 0::bigint)
        )
      `;
      acquired.resolve(backendPid);
      await released.promise;
    },
    { timeout: 10_000 },
  );
  void done.catch((error: unknown) => {
    acquired.reject(error);
  });

  return {
    backendPid: await acquired.promise,
    done,
    release: () => released.resolve(),
  };
}

async function holdRefreshFamilyRows(
  database: DatabaseClient,
  familyId: string,
): Promise<HeldFamilyLock> {
  const acquired = Promise.withResolvers<number>();
  const released = Promise.withResolvers<void>();
  const done = database.prisma.$transaction(
    async (transaction) => {
      const [{ backendPid }] = await transaction.$queryRaw<
        Array<{ backendPid: number }>
      >`
        SELECT pg_backend_pid()::integer AS "backendPid"
        FROM refresh_tokens
        WHERE family_id = ${familyId}::uuid
        FOR UPDATE
      `;
      acquired.resolve(backendPid);
      await released.promise;
    },
    { timeout: 10_000 },
  );
  void done.catch((error: unknown) => {
    acquired.reject(error);
  });

  return {
    backendPid: await acquired.promise,
    done,
    release: () => released.resolve(),
  };
}

async function waitForBlockedByBackend(
  database: DatabaseClient,
  backendPid: number,
  expectedCount: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [{ count }] = await database.prisma.$queryRaw<
      Array<{ count: number }>
    >`
      SELECT count(*)::integer AS "count"
      FROM pg_stat_activity
      WHERE pid <> ${backendPid}
        AND ${backendPid} = ANY(pg_blocking_pids(pid))
    `;

    if (count >= expectedCount) {
      return;
    }

    await delay(10);
  }

  throw new Error(
    `Expected ${expectedCount} operations blocked by backend ${backendPid}`,
  );
}

async function settlesWithin<T>(
  operation: Promise<T>,
  timeoutMs = 1_000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Operation did not settle within ${timeoutMs}ms`));
    }, timeoutMs);

    void operation.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface ControlledUserErasure {
  backendPid: number;
  done: Promise<void>;
  locked: Promise<void>;
  release: () => void;
}

async function startControlledUserErasure(
  database: DatabaseClient,
  userId: string,
  erasedAt: Date,
): Promise<ControlledUserErasure> {
  const started = Promise.withResolvers<number>();
  const locked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  void locked.promise.catch(() => {});
  const done = database.prisma.$transaction(
    async (transaction) => {
      const [{ backendPid }] = await transaction.$queryRaw<
        Array<{ backendPid: number }>
      >`
        SELECT pg_backend_pid()::integer AS "backendPid"
      `;
      started.resolve(backendPid);

      const users = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM users
        WHERE id = ${userId}::uuid
        FOR UPDATE
      `;

      if (users.length !== 1) {
        throw new Error("Test erasure user disappeared before locking");
      }

      locked.resolve();
      await released.promise;
      await transaction.user.update({
        where: { id: userId },
        data: {
          email: null,
          firstName: null,
          lastName: null,
          passwordHash: null,
          oauthProvider: null,
          oauthSubject: null,
          totpSecret: null,
          updatedAt: erasedAt,
        },
      });
      await transaction.refreshToken.deleteMany({ where: { userId } });
    },
    { timeout: 10_000 },
  );
  void done.catch((error: unknown) => {
    started.reject(error);
    locked.reject(error);
  });

  return {
    backendPid: await started.promise,
    done,
    locked: locked.promise,
    release: () => released.resolve(),
  };
}

const FORCED_CLEANUP_FAILURE_FAMILY_ID =
  "00000000-0000-0000-0000-0000000000ff";
const LATER_CLEANUP_FAMILY_ID = "00000000-0000-0000-0000-000000000100";

async function installCleanupFailureTrigger(
  database: DatabaseClient,
): Promise<void> {
  await database.prisma.$executeRaw`
    DROP TRIGGER IF EXISTS test_fail_refresh_cleanup_delete
    ON refresh_tokens
  `;
  await database.prisma.$executeRaw`
    CREATE OR REPLACE FUNCTION test_fail_refresh_cleanup_delete()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF OLD.family_id = '00000000-0000-0000-0000-0000000000ff'::uuid THEN
        RAISE EXCEPTION 'forced refresh cleanup failure'
          USING ERRCODE = '55P03';
      END IF;
      RETURN OLD;
    END;
    $$
  `;
  await database.prisma.$executeRaw`
    CREATE TRIGGER test_fail_refresh_cleanup_delete
    BEFORE DELETE ON refresh_tokens
    FOR EACH ROW
    EXECUTE FUNCTION test_fail_refresh_cleanup_delete()
  `;
}

async function removeCleanupFailureTrigger(
  database: DatabaseClient,
): Promise<void> {
  await database.prisma.$executeRaw`
    DROP TRIGGER IF EXISTS test_fail_refresh_cleanup_delete
    ON refresh_tokens
  `;
  await database.prisma.$executeRaw`
    DROP FUNCTION IF EXISTS test_fail_refresh_cleanup_delete()
  `;
}

test("cleanup deletes expired families as complete units and leaves live families intact", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma, () => createdAt);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const cleanupAt = new Date("2026-09-02T12:00:00.000Z");
  const expiredAt = new Date("2026-08-05T12:00:00.000Z");
  const liveAt = new Date("2026-10-01T12:00:00.000Z");
  const userId = await createTestUser(database, createdAt);
  const expiredFamilyId = randomUUID();
  const liveFamilyId = randomUUID();
  const initial = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  const liveInitial = refreshCredentials.generate();
  const liveAncestor = refreshCredentials.generate();

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId: expiredFamilyId,
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt: expiredAt,
    });
    await createTestRefreshSession(repository, {
      userId,
      familyId: liveFamilyId,
      tokenHash: liveInitial.tokenHash,
      createdAt,
      expiresAt: liveAt,
    });
    const rotation = await repository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: { id: randomUUID(), tokenHash: successor.tokenHash },
    });
    assert.equal(rotation.kind, "rotated");
    const replayRevokedLiveFamily = await repository.rotateRefreshSession({
      tokenHash: liveInitial.tokenHash,
      successor: { id: randomUUID(), tokenHash: liveAncestor.tokenHash },
    });
    assert.equal(replayRevokedLiveFamily.kind, "rotated");

    const result = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: cleanupAt,
    });

    assert.deepEqual(result.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 2,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(result.lastFamilyId, expiredFamilyId);
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId: expiredFamilyId },
      }),
      0,
    );
    const liveRows = await database.prisma.refreshToken.findMany({
      where: { familyId: liveFamilyId },
      orderBy: { createdAt: "asc" },
    });
    assert.equal(liveRows.length, 2);
    assert.equal(
      liveRows.every((row) => row.expiresAt.getTime() === liveAt.getTime()),
      true,
    );
    assert.equal(
      liveRows.some((row) => row.revokedAt === null),
      true,
    );
  } finally {
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});

test("cleanup observes the strict now >= expiresAt boundary", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const userId = await createTestUser(database, createdAt);
  const familyId = randomUUID();
  const token = refreshCredentials.generate();

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: token.tokenHash,
      createdAt,
      expiresAt,
    });

    const beforeBoundary = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: new Date(expiresAt.getTime() - 1),
    });
    assert.deepEqual(beforeBoundary.summary, {
      processedFamilies: 0,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(beforeBoundary.lastFamilyId, null);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      1,
    );

    const atBoundary = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual(atBoundary.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(atBoundary.lastFamilyId, familyId);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      0,
    );
  } finally {
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});

test("cleanup never selects a family with a future generation", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const cleanupAt = new Date("2026-09-02T12:00:00.000Z");
  const pastExpiry = new Date("2026-09-01T12:00:00.000Z");
  const futureExpiry = new Date("2026-10-01T12:00:00.000Z");
  const userId = await createTestUser(database, createdAt);
  const familyId = randomUUID();
  const expiredGeneration = refreshCredentials.generate();
  const futureGeneration = refreshCredentials.generate();

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: expiredGeneration.tokenHash,
      createdAt,
      expiresAt: pastExpiry,
    });
    await database.prisma.refreshToken.create({
      data: {
        id: randomUUID(),
        userId,
        familyId,
        tokenHash: futureGeneration.tokenHash,
        expiresAt: futureExpiry,
        revokedAt: null,
        createdAt,
      },
    });

    const result = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: cleanupAt,
    });

    assert.deepEqual(result.summary, {
      processedFamilies: 0,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(result.lastFamilyId, null);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      2,
    );
  } finally {
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});

test("cleanup reports transaction failures separately from contention", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const userId = await createTestUser(database, createdAt);
  const failedToken = refreshCredentials.generate();
  const laterToken = refreshCredentials.generate();

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId: FORCED_CLEANUP_FAILURE_FAMILY_ID,
      tokenHash: failedToken.tokenHash,
      createdAt,
      expiresAt,
    });
    await createTestRefreshSession(repository, {
      userId,
      familyId: LATER_CLEANUP_FAMILY_ID,
      tokenHash: laterToken.tokenHash,
      createdAt,
      expiresAt,
    });
    await installCleanupFailureTrigger(database);

    const result = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });

    assert.deepEqual(result.summary, {
      processedFamilies: 2,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 1,
    });
    assert.deepEqual(result.failures, [
      {
        errorType: "DatabaseError",
        errorCode: "55P03",
      },
    ]);
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId: FORCED_CLEANUP_FAILURE_FAMILY_ID },
      }),
      1,
    );
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId: LATER_CLEANUP_FAMILY_ID },
      }),
      0,
    );

    await removeCleanupFailureTrigger(database);
    const retry = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual(retry.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.deepEqual(retry.failures, []);
  } finally {
    await removeCleanupFailureTrigger(database);
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});

test("cleanup skips a family busy with rotation and retries it next pass", async () => {
  const database = createDatabaseClient(databaseUrl);
  const rotationDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const rotatedAt = new Date("2026-08-04T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const repository = createAuthRepository(database.prisma, () => rotatedAt);
  const rotationRepository = createAuthRepository(
    rotationDatabase.prisma,
    () => rotatedAt,
  );
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let rotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
    | undefined;
  let cleanup:
    | ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt,
    });
    heldLock = await holdRefreshFamilyLock(controlDatabase, familyId);
    rotation = rotationRepository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: { id: randomUUID(), tokenHash: successor.tokenHash },
    });
    await waitForBlockedByBackend(database, heldLock.backendPid, 1);

    cleanup = repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    const busyResult = await settlesWithin(cleanup);
    assert.deepEqual(busyResult.summary, {
      processedFamilies: 1,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 1,
      failedFamilies: 0,
    });
    assert.deepEqual(busyResult.failures, []);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      1,
    );

    heldLock.release();
    assert.equal((await rotation).kind, "rotated");
    await heldLock.done;
    const retry = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual(retry.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 2,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      0,
    );
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      rotation?.catch(() => {}),
      cleanup?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      rotationDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("cleanup skips a family busy with logout and retries it next pass", async () => {
  const database = createDatabaseClient(databaseUrl);
  const logoutDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const changedAt = new Date("2026-08-04T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const repository = createAuthRepository(database.prisma, () => changedAt);
  const logoutRepository = createAuthRepository(
    logoutDatabase.prisma,
    () => changedAt,
  );
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let logout:
    | ReturnType<AuthRepository["revokeRefreshFamily"]>
    | undefined;
  let cleanup:
    | ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt,
    });
    const rotation = await repository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: { id: randomUUID(), tokenHash: successor.tokenHash },
    });
    assert.equal(rotation.kind, "rotated");
    heldLock = await holdRefreshFamilyLock(controlDatabase, familyId);
    logout = logoutRepository.revokeRefreshFamily({
      tokenHash: successor.tokenHash,
    });
    await waitForBlockedByBackend(database, heldLock.backendPid, 1);

    cleanup = repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    const busyResult = await settlesWithin(cleanup);
    assert.deepEqual(busyResult.summary, {
      processedFamilies: 1,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 1,
      failedFamilies: 0,
    });
    assert.deepEqual(busyResult.failures, []);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      2,
    );

    heldLock.release();
    await logout;
    await heldLock.done;
    const retry = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual(retry.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 2,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      0,
    );
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      logout?.catch(() => {}),
      cleanup?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      logoutDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("cleanup skips a busy family, deletes later candidates, and retries it", async () => {
  const database = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const busyFamilyId = "00000000-0000-0000-0000-000000000001";
  const laterFamilyId = "00000000-0000-0000-0000-000000000002";
  const userId = await createTestUser(database, createdAt);
  const busyToken = refreshCredentials.generate();
  const laterToken = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let cleanup:
    | ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId: busyFamilyId,
      tokenHash: busyToken.tokenHash,
      createdAt,
      expiresAt,
    });
    await createTestRefreshSession(repository, {
      userId,
      familyId: laterFamilyId,
      tokenHash: laterToken.tokenHash,
      createdAt,
      expiresAt,
    });
    heldLock = await holdRefreshFamilyLock(controlDatabase, busyFamilyId);

    cleanup = repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual((await settlesWithin(cleanup)).summary, {
      processedFamilies: 2,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 1,
      failedFamilies: 0,
    });
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId: busyFamilyId },
      }),
      1,
    );
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId: laterFamilyId },
      }),
      0,
    );

    heldLock.release();
    await heldLock.done;
    const retry = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual(retry.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(
      await database.prisma.refreshToken.count({ where: { userId } }),
      0,
    );
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      cleanup?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("concurrent cleanup workers cannot double-delete a family", async () => {
  const database = createDatabaseClient(databaseUrl);
  const secondWorkerDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const secondWorkerRepository = createAuthRepository(
    secondWorkerDatabase.prisma,
  );
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const token = refreshCredentials.generate();
  let heldRows: HeldFamilyLock | undefined;
  let firstWorker:
    | ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>
    | undefined;
  let secondWorker:
    | ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: token.tokenHash,
      createdAt,
      expiresAt,
    });
    // Worker one acquires the advisory lock, then blocks deleting the row.
    // Worker two must observe the held advisory lock and fail immediately.
    heldRows = await holdRefreshFamilyRows(controlDatabase, familyId);
    firstWorker = repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    await waitForBlockedByBackend(database, heldRows.backendPid, 1);

    secondWorker = secondWorkerRepository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual((await settlesWithin(secondWorker)).summary, {
      processedFamilies: 1,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 1,
      failedFamilies: 0,
    });

    heldRows.release();
    assert.deepEqual((await firstWorker).summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    await heldRows.done;
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      0,
    );
  } finally {
    heldRows?.release();
    await Promise.all([
      heldRows?.done.catch(() => {}),
      firstWorker?.catch(() => {}),
      secondWorker?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      secondWorkerDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("cleanup does not wait behind D11 erasure", async () => {
  const database = createDatabaseClient(databaseUrl);
  const erasureDatabase = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const changedAt = new Date("2026-08-03T12:01:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const token = refreshCredentials.generate();
  let erasure: ControlledUserErasure | undefined;
  let cleanup:
    | ReturnType<AuthRepository["deleteExpiredRefreshFamilies"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: token.tokenHash,
      createdAt,
      expiresAt,
    });
    erasure = await startControlledUserErasure(
      erasureDatabase,
      userId,
      changedAt,
    );
    await erasure.locked;

    cleanup = repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    const busyResult = await settlesWithin(cleanup);
    assert.deepEqual(busyResult.summary, {
      processedFamilies: 1,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 1,
      failedFamilies: 0,
    });
    assert.deepEqual(busyResult.failures, []);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      1,
    );

    erasure.release();
    await erasure.done;
    const retry = await repository.deleteExpiredRefreshFamilies({
      batchSize: 10,
      now: expiresAt,
    });
    assert.deepEqual(retry.summary, {
      processedFamilies: 0,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(
      await database.prisma.refreshToken.count({ where: { familyId } }),
      0,
    );
  } finally {
    erasure?.release();
    await Promise.all([
      erasure?.done.catch(() => {}),
      cleanup?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      erasureDatabase.disconnect(),
    ]);
  }
});

test("cleanup shutdown and disconnect complete while a family lock is busy", async () => {
  const database = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const token = refreshCredentials.generate();
  const completed = Promise.withResolvers<RefreshCleanupSummary>();
  let heldLock: HeldFamilyLock | undefined;
  let cleanup: ReturnType<typeof createRefreshCleanupService> | undefined;
  let shutdown: Promise<void> | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: token.tokenHash,
      createdAt,
      expiresAt,
    });
    heldLock = await holdRefreshFamilyLock(controlDatabase, familyId);
    cleanup = createRefreshCleanupService({
      repository,
      now: () => expiresAt,
      intervalSeconds: 3_600,
      batchSize: 10,
      enabled: true,
      logger: {
        info(object) {
          completed.resolve(object as RefreshCleanupSummary);
        },
        error(object, message) {
          completed.reject(new Error(message, { cause: object }));
        },
      },
    });

    cleanup.start();
    assert.deepEqual(await settlesWithin(completed.promise, 2_000), {
      processedFamilies: 1,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 1,
      failedFamilies: 0,
    });

    shutdown = (async () => {
      await cleanup?.stop();
      await database.disconnect();
    })();
    await settlesWithin(shutdown, 2_000);
  } finally {
    await cleanup?.stop().catch(() => {});
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      shutdown?.catch(() => {}),
    ]);
    await deleteTestUser(controlDatabase, userId);
    await Promise.all([
      database.disconnect().catch(() => {}),
      controlDatabase.disconnect(),
    ]);
  }
});

test("cleanup selects candidates in bounded batches and advances the keyset cursor", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const userId = await createTestUser(database, createdAt);

  try {
    const familyIds: string[] = [];

    for (let index = 0; index < 3; index += 1) {
      const familyId = randomUUID();
      const token = refreshCredentials.generate();
      await createTestRefreshSession(repository, {
        userId,
        familyId,
        tokenHash: token.tokenHash,
        createdAt,
        expiresAt,
      });
      familyIds.push(familyId);
    }

    const firstPass = await repository.deleteExpiredRefreshFamilies({
      batchSize: 2,
      now: expiresAt,
    });
    assert.deepEqual(firstPass.summary, {
      processedFamilies: 2,
      deletedFamilies: 2,
      deletedGenerations: 2,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(familyIds.includes(firstPass.lastFamilyId ?? ""), true);
    assert.equal(
      await database.prisma.refreshToken.count({ where: { userId } }),
      1,
    );

    const secondPass = await repository.deleteExpiredRefreshFamilies({
      batchSize: 2,
      now: expiresAt,
      after: firstPass.lastFamilyId ?? undefined,
    });
    assert.deepEqual(secondPass.summary, {
      processedFamilies: 1,
      deletedFamilies: 1,
      deletedGenerations: 1,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(
      await database.prisma.refreshToken.count({ where: { userId } }),
      0,
    );

    const emptyPass = await repository.deleteExpiredRefreshFamilies({
      batchSize: 2,
      now: expiresAt,
    });
    assert.deepEqual(emptyPass.summary, {
      processedFamilies: 0,
      deletedFamilies: 0,
      deletedGenerations: 0,
      busyFamilies: 0,
      failedFamilies: 0,
    });
    assert.equal(emptyPass.lastFamilyId, null);
  } finally {
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});
