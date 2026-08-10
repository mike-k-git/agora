import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { ApplicationError } from "../../src/errors/application-error";
import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { Prisma } from "../../src/generated/prisma/client";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import {
  createPasswordService,
  type PasswordService,
} from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import {
  createAuthRepository,
  REFRESH_FAMILY_LOCK_NAME_PREFIX,
  type AuthRepository,
} from "../../src/modules/auth/repository";
import {
  createAuthService,
  RefreshCredentialReplayError,
} from "../../src/modules/auth/service";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const unusedPasswords: PasswordService = {
  async hash() {
    throw new Error("Password service should not be used by this test");
  },
  async verify() {
    throw new Error("Password service should not be used by this test");
  },
  async verifyDummy() {
    throw new Error("Password service should not be used by this test");
  },
};

async function createTestUser(
  database: DatabaseClient,
  now: Date,
): Promise<string> {
  const userId = randomUUID();
  await database.prisma.user.create({
    data: {
      id: userId,
      email: `refresh-${userId}@example.com`,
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

async function waitForBackendToBeBlocked(
  database: DatabaseClient,
  backendPid: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [{ count }] = await database.prisma.$queryRaw<
      Array<{ count: number }>
    >`
      SELECT cardinality(pg_blocking_pids(${backendPid}))::integer AS "count"
    `;

    if (count > 0) {
      return;
    }

    await delay(10);
  }

  throw new Error(`Expected backend ${backendPid} to be blocked`);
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

test("concurrent canonical registrations create one user and return one conflict", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const uniquePart = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const email = `auth-race-${uniquePart}@example.com`;

  try {
    let lookupCount = 0;
    let releaseLookups: () => void = () => {};
    const bothLookupsCompleted = new Promise<void>((resolve) => {
      releaseLookups = resolve;
    });
    const racingRepository: AuthRepository = {
      ...repository,
      async findCredentialsByEmail(canonicalEmail) {
        const user = await repository.findCredentialsByEmail(canonicalEmail);
        lookupCount += 1;

        if (lookupCount === 2) {
          releaseLookups();
        }

        await bothLookupsCompleted;
        return user;
      },
    };
    const auth = createAuthService({
      repository: racingRepository,
      passwords: await createPasswordService(),
      accessTokens: createAccessTokenService(Buffer.alloc(32, 19)),
      refreshCredentials: createRefreshCredentialService(),
    });
    const results = await Promise.allSettled([
      auth.register(` ${email.toUpperCase()} `, "password-123"),
      auth.register(email, "password-456"),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].status, "rejected");

    if (!(rejected[0].reason instanceof ApplicationError)) {
      throw rejected[0].reason;
    }

    assert.equal(rejected[0].reason.statusCode, 409);

    const users = await database.prisma.user.findMany({
      where: { email },
      select: {
        createdAt: true,
        email: true,
        passwordHash: true,
        updatedAt: true,
        _count: {
          select: {
            memberships: true,
            organizationAdmins: true,
            refreshTokens: true,
          },
        },
      },
    });
    assert.equal(users.length, 1);
    assert.equal(users[0].createdAt instanceof Date, true);
    assert.equal(users[0].email, email);
    assert.match(users[0].passwordHash ?? "", /^\$argon2id\$v=19\$/u);
    assert.equal(users[0].updatedAt instanceof Date, true);
    assert.equal(users[0]._count.memberships, 0);
    assert.equal(users[0]._count.organizationAdmins, 0);
    assert.equal(users[0]._count.refreshTokens, 0);
  } finally {
    await database.prisma.user.deleteMany({ where: { email } });
    await database.disconnect();
  }
});

test("D11 erasure prevents a waiting login session and rotation from recreating credentials", async () => {
  const database = createDatabaseClient(databaseUrl);
  const creationDatabase = createDatabaseClient(databaseUrl);
  const rotationDatabase = createDatabaseClient(databaseUrl);
  const erasureDatabase = createDatabaseClient(databaseUrl);
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const changedAt = new Date("2026-08-03T12:01:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const repository = createAuthRepository(database.prisma, () => changedAt);
  const creationRepository = createAuthRepository(
    creationDatabase.prisma,
    () => changedAt,
  );
  const rotationRepository = createAuthRepository(
    rotationDatabase.prisma,
    () => changedAt,
  );
  const refreshCredentials = createRefreshCredentialService();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const newLogin = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  let erasure: ControlledUserErasure | undefined;
  let creation:
    | ReturnType<AuthRepository["createRefreshSession"]>
    | undefined;
  let rotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId: randomUUID(),
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt,
    });
    erasure = await startControlledUserErasure(
      erasureDatabase,
      userId,
      changedAt,
    );
    await erasure.locked;

    creation = creationRepository.createRefreshSession({
      id: randomUUID(),
      userId,
      familyId: randomUUID(),
      tokenHash: newLogin.tokenHash,
      createdAt: changedAt,
      expiresAt,
    });
    rotation = rotationRepository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: { id: randomUUID(), tokenHash: successor.tokenHash },
    });
    await waitForBlockedByBackend(database, erasure.backendPid, 2);

    erasure.release();
    const [creationResult, rotationResult] = await Promise.all([
      creation,
      rotation,
    ]);
    await erasure.done;

    assert.equal(creationResult, "invalid-user");
    assert.deepEqual(rotationResult, { kind: "invalid" });
    assert.equal(
      await database.prisma.refreshToken.count({ where: { userId } }),
      0,
    );
    const user = await database.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, passwordHash: true },
    });
    assert.deepEqual(user, { email: null, passwordHash: null });
  } finally {
    erasure?.release();
    await Promise.all([
      erasure?.done.catch(() => {}),
      creation?.catch(() => {}),
      rotation?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      creationDatabase.disconnect(),
      rotationDatabase.disconnect(),
      erasureDatabase.disconnect(),
    ]);
  }
});

test("D11 erasure waits for an in-flight rotation and then deletes its successor", async () => {
  const database = createDatabaseClient(databaseUrl);
  const rotationDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const erasureDatabase = createDatabaseClient(databaseUrl);
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const changedAt = new Date("2026-08-03T12:01:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const repository = createAuthRepository(database.prisma, () => changedAt);
  const rotationRepository = createAuthRepository(
    rotationDatabase.prisma,
    () => changedAt,
  );
  const refreshCredentials = createRefreshCredentialService();
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let erasure: ControlledUserErasure | undefined;
  let rotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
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

    erasure = await startControlledUserErasure(
      erasureDatabase,
      userId,
      changedAt,
    );
    await waitForBackendToBeBlocked(database, erasure.backendPid);
    heldLock.release();
    assert.equal((await rotation).kind, "rotated");
    await heldLock.done;
    await erasure.locked;
    erasure.release();
    await erasure.done;

    assert.equal(
      await database.prisma.refreshToken.count({ where: { userId } }),
      0,
    );
    const user = await database.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, passwordHash: true },
    });
    assert.deepEqual(user, { email: null, passwordHash: null });
  } finally {
    heldLock?.release();
    erasure?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      erasure?.done.catch(() => {}),
      rotation?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      rotationDatabase.disconnect(),
      controlDatabase.disconnect(),
      erasureDatabase.disconnect(),
    ]);
  }
});

test("rotation retains history and replay revocation commits before the public error", async () => {
  const database = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  let currentTime = createdAt;
  const repository = createAuthRepository(database.prisma, () => currentTime);
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt,
    });
    const auth = createAuthService({
      repository,
      passwords: unusedPasswords,
      accessTokens: createAccessTokenService(
        Buffer.alloc(32, 23),
        () => currentTime,
      ),
      refreshCredentials,
      now: () => currentTime,
    });
    currentTime = new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1_000);
    const rotated = await auth.refresh(initial.token);
    const successorHash = refreshCredentials.hash(rotated.refreshToken);

    assert.equal(rotated.refreshExpiresAt.getTime(), expiresAt.getTime());
    assert.notEqual(successorHash, null);

    let replayCommitted = false;
    await assert.rejects(
      auth.refresh(initial.token).catch(async (error: unknown) => {
        replayCommitted =
          (await database.prisma.refreshToken.count({
            where: { familyId, revokedAt: null },
          })) === 0;
        throw error;
      }),
      (error) => error instanceof RefreshCredentialReplayError,
    );
    assert.equal(replayCommitted, true);

    const rows = await database.prisma.refreshToken.findMany({
      where: { familyId },
      orderBy: { createdAt: "asc" },
    });
    assert.equal(rows.length, 2);
    assert.equal(rows.every((row) => row.userId === userId), true);
    assert.equal(
      rows.every((row) => row.expiresAt.getTime() === expiresAt.getTime()),
      true,
    );
    assert.equal(rows.every((row) => row.revokedAt !== null), true);
    assert.equal(rows.some((row) => row.tokenHash === successorHash), true);
    assert.equal(
      rows.every(
        (row) =>
          row.tokenHash !== initial.token &&
          row.tokenHash !== rotated.refreshToken,
      ),
      true,
    );
  } finally {
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});

test("concurrent rotations serialize on the family and cannot leave a usable successor", async () => {
  const database = createDatabaseClient(databaseUrl);
  const firstDatabase = createDatabaseClient(databaseUrl);
  const secondDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const rotatedAt = new Date("2026-08-03T12:01:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const repository = createAuthRepository(database.prisma, () => rotatedAt);
  const firstRepository = createAuthRepository(
    firstDatabase.prisma,
    () => rotatedAt,
  );
  const secondRepository = createAuthRepository(
    secondDatabase.prisma,
    () => rotatedAt,
  );
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const firstSuccessor = refreshCredentials.generate();
  const secondSuccessor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let firstRotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
    | undefined;
  let secondRotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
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
    firstRotation = firstRepository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: {
        id: randomUUID(),
        tokenHash: firstSuccessor.tokenHash,
      },
    });
    secondRotation = secondRepository.rotateRefreshSession({
      tokenHash: initial.tokenHash,
      successor: {
        id: randomUUID(),
        tokenHash: secondSuccessor.tokenHash,
      },
    });

    await waitForBlockedByBackend(database, heldLock.backendPid, 2);
    heldLock.release();
    const results = await Promise.all([firstRotation, secondRotation]);
    await heldLock.done;
    heldLock = undefined;

    assert.deepEqual(
      results.map((result) => result.kind).sort(),
      ["replay", "rotated"],
    );
    const rows = await database.prisma.refreshToken.findMany({
      where: { familyId },
    });
    assert.equal(rows.length, 2);
    assert.equal(rows.every((row) => row.revokedAt !== null), true);
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      firstRotation?.catch(() => {}),
      secondRotation?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      firstDatabase.disconnect(),
      secondDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("rotation samples the strict expiry boundary after acquiring the family lock", async () => {
  const database = createDatabaseClient(databaseUrl);
  const rotationDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  let currentTime = new Date(expiresAt.getTime() - 1);
  const repository = createAuthRepository(database.prisma, () => currentTime);
  const rotationRepository = createAuthRepository(
    rotationDatabase.prisma,
    () => currentTime,
  );
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const successor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let rotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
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
      successor: {
        id: randomUUID(),
        tokenHash: successor.tokenHash,
      },
    });
    await waitForBlockedByBackend(database, heldLock.backendPid, 1);

    currentTime = expiresAt;
    heldLock.release();
    assert.deepEqual(await rotation, { kind: "invalid" });
    await heldLock.done;
    heldLock = undefined;

    const rows = await database.prisma.refreshToken.findMany({
      where: { familyId },
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].revokedAt, null);
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      rotation?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      rotationDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("a blocked family does not serialize rotation in an independent family", async () => {
  const database = createDatabaseClient(databaseUrl);
  const blockedDatabase = createDatabaseClient(databaseUrl);
  const independentDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const rotatedAt = new Date("2026-08-03T12:01:00.000Z");
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const repository = createAuthRepository(database.prisma, () => rotatedAt);
  const blockedRepository = createAuthRepository(
    blockedDatabase.prisma,
    () => rotatedAt,
  );
  const independentRepository = createAuthRepository(
    independentDatabase.prisma,
    () => rotatedAt,
  );
  const blockedFamilyId = randomUUID();
  const independentFamilyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const blockedToken = refreshCredentials.generate();
  const independentToken = refreshCredentials.generate();
  const blockedSuccessor = refreshCredentials.generate();
  const independentSuccessor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let blockedRotation: ReturnType<AuthRepository["rotateRefreshSession"]> | undefined;
  let independentRotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
    | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId: blockedFamilyId,
      tokenHash: blockedToken.tokenHash,
      createdAt,
      expiresAt,
    });
    await createTestRefreshSession(repository, {
      userId,
      familyId: independentFamilyId,
      tokenHash: independentToken.tokenHash,
      createdAt,
      expiresAt,
    });
    heldLock = await holdRefreshFamilyLock(controlDatabase, blockedFamilyId);
    blockedRotation = blockedRepository.rotateRefreshSession({
      tokenHash: blockedToken.tokenHash,
      successor: {
        id: randomUUID(),
        tokenHash: blockedSuccessor.tokenHash,
      },
    });
    await waitForBlockedByBackend(database, heldLock.backendPid, 1);

    independentRotation = independentRepository.rotateRefreshSession({
      tokenHash: independentToken.tokenHash,
      successor: {
        id: randomUUID(),
        tokenHash: independentSuccessor.tokenHash,
      },
    });
    const independentOutcome = await Promise.race([
      independentRotation.then((result) => ({ result })),
      delay(1_000).then(() => ({ result: null })),
    ]);

    assert.notEqual(independentOutcome.result, null);
    assert.equal(independentOutcome.result?.kind, "rotated");
    heldLock.release();
    assert.equal((await blockedRotation).kind, "rotated");
    await heldLock.done;
    heldLock = undefined;
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      blockedRotation?.catch(() => {}),
      independentRotation?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      blockedDatabase.disconnect(),
      independentDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("rotation racing logout cannot insert a usable successor after revocation", async () => {
  const database = createDatabaseClient(databaseUrl);
  const rotationDatabase = createDatabaseClient(databaseUrl);
  const logoutDatabase = createDatabaseClient(databaseUrl);
  const controlDatabase = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const changedAt = new Date("2026-08-03T12:01:00.000Z");
  const repository = createAuthRepository(database.prisma, () => changedAt);
  const rotationRepository = createAuthRepository(
    rotationDatabase.prisma,
    () => changedAt,
  );
  const logoutRepository = createAuthRepository(
    logoutDatabase.prisma,
    () => changedAt,
  );
  const familyId = randomUUID();
  const userId = await createTestUser(database, createdAt);
  const initial = refreshCredentials.generate();
  const current = refreshCredentials.generate();
  const racingSuccessor = refreshCredentials.generate();
  let heldLock: HeldFamilyLock | undefined;
  let rotation:
    | ReturnType<AuthRepository["rotateRefreshSession"]>
    | undefined;
  let logout: ReturnType<AuthRepository["revokeRefreshFamily"]> | undefined;

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId,
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt: new Date("2026-09-02T12:00:00.000Z"),
    });
    assert.equal(
      (
        await repository.rotateRefreshSession({
          tokenHash: initial.tokenHash,
          successor: {
            id: randomUUID(),
            tokenHash: current.tokenHash,
          },
        })
      ).kind,
      "rotated",
    );
    heldLock = await holdRefreshFamilyLock(controlDatabase, familyId);
    rotation = rotationRepository.rotateRefreshSession({
      tokenHash: current.tokenHash,
      successor: {
        id: randomUUID(),
        tokenHash: racingSuccessor.tokenHash,
      },
    });
    logout = logoutRepository.revokeRefreshFamily({
      tokenHash: initial.tokenHash,
    });

    await waitForBlockedByBackend(database, heldLock.backendPid, 2);
    heldLock.release();
    await Promise.all([rotation, logout]);
    await heldLock.done;
    heldLock = undefined;

    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId, revokedAt: null },
      }),
      0,
    );
  } finally {
    heldLock?.release();
    await Promise.all([
      heldLock?.done.catch(() => {}),
      rotation?.catch(() => {}),
      logout?.catch(() => {}),
    ]);
    await deleteTestUser(database, userId);
    await Promise.all([
      database.disconnect(),
      rotationDatabase.disconnect(),
      logoutDatabase.disconnect(),
      controlDatabase.disconnect(),
    ]);
  }
});

test("a failed successor insert rolls back predecessor consumption", async () => {
  const database = createDatabaseClient(databaseUrl);
  const refreshCredentials = createRefreshCredentialService();
  const createdAt = new Date("2026-08-03T12:00:00.000Z");
  const changedAt = new Date("2026-08-03T12:01:00.000Z");
  const repository = createAuthRepository(database.prisma, () => changedAt);
  const expiresAt = new Date("2026-09-02T12:00:00.000Z");
  const userId = await createTestUser(database, createdAt);
  const firstFamilyId = randomUUID();
  const secondFamilyId = randomUUID();
  const initial = refreshCredentials.generate();
  const collision = refreshCredentials.generate();

  try {
    await createTestRefreshSession(repository, {
      userId,
      familyId: firstFamilyId,
      tokenHash: initial.tokenHash,
      createdAt,
      expiresAt,
    });
    await createTestRefreshSession(repository, {
      userId,
      familyId: secondFamilyId,
      tokenHash: collision.tokenHash,
      createdAt,
      expiresAt,
    });

    await assert.rejects(
      repository.rotateRefreshSession({
        tokenHash: initial.tokenHash,
        successor: {
          id: randomUUID(),
          tokenHash: collision.tokenHash,
        },
      }),
      (error) =>
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        error.meta?.modelName === "RefreshToken",
    );

    const predecessor = await database.prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: initial.tokenHash },
    });
    assert.equal(predecessor.revokedAt, null);
    assert.equal(
      await database.prisma.refreshToken.count({
        where: { familyId: firstFamilyId },
      }),
      1,
    );
    const collisionRow =
      await database.prisma.refreshToken.findUniqueOrThrow({
        where: { tokenHash: collision.tokenHash },
      });
    assert.equal(collisionRow.familyId, secondFamilyId);
    assert.equal(collisionRow.revokedAt, null);
  } finally {
    await deleteTestUser(database, userId);
    await database.disconnect();
  }
});
