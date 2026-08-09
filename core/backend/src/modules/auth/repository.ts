import { randomUUID } from "node:crypto";

import { Prisma, type PrismaClient } from "../../generated/prisma/client";

export interface CredentialUser {
  id: string;
  passwordHash: string | null;
}

export interface PublicUser {
  id: string;
  email: string | null;
}

export interface CreateRefreshSessionInput {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

export type CreateRefreshSessionResult = "created" | "invalid-user";

export interface RotateRefreshSessionInput {
  tokenHash: string;
  successor: {
    id: string;
    tokenHash: string;
  };
}

export type RotateRefreshSessionResult =
  | { kind: "invalid" }
  | { kind: "replay"; familyId: string }
  | { kind: "rotated"; expiresAt: Date; userId: string };

export interface RevokeRefreshFamilyInput {
  tokenHash: string;
}

export interface DeleteExpiredRefreshFamiliesInput {
  batchSize: number;
  now: Date;
  /** Keyset cursor: only families with family_id greater than this are considered. */
  after?: string;
}

export interface RefreshCleanupSummary {
  processedFamilies: number;
  deletedFamilies: number;
  deletedGenerations: number;
  busyFamilies: number;
  failedFamilies: number;
}

export interface RefreshCleanupFailure {
  errorType:
    | "DatabaseError"
    | "PrismaClientKnownRequestError"
    | "PrismaClientUnknownRequestError"
    | "PrismaClientInitializationError"
    | "PrismaClientValidationError"
    | "TypeError"
    | "RangeError"
    | "ReferenceError"
    | "SyntaxError"
    | "Error"
    | "Unknown";
  errorCode?: string;
}

export interface DeleteExpiredRefreshFamiliesResult {
  summary: RefreshCleanupSummary;
  failures: RefreshCleanupFailure[];
  /** family_id of the last selected family, or null when no candidates remain. */
  lastFamilyId: string | null;
}

export interface AuthRepository {
  createPasswordUser(email: string, passwordHash: string): Promise<PublicUser>;
  createRefreshSession(
    input: CreateRefreshSessionInput,
  ): Promise<CreateRefreshSessionResult>;
  findCredentialsByEmail(email: string): Promise<CredentialUser | null>;
  findPublicUserById(userId: string): Promise<PublicUser | null>;
  rotateRefreshSession(
    input: RotateRefreshSessionInput,
  ): Promise<RotateRefreshSessionResult>;
  revokeRefreshFamily(input: RevokeRefreshFamilyInput): Promise<void>;
  deleteExpiredRefreshFamilies(
    input: DeleteExpiredRefreshFamiliesInput,
  ): Promise<DeleteExpiredRefreshFamiliesResult>;
}

export class EmailAlreadyExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super("A user with this email already exists", options);
    this.name = "EmailAlreadyExistsError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function targetsOnlyEmail(value: unknown): boolean {
  return (
    value === "email" ||
    value === "users_email_key" ||
    (Array.isArray(value) && value.length === 1 && value[0] === "email")
  );
}

function isEmailUniqueViolation(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }

  const metadata = error.meta;

  if (!isRecord(metadata) || metadata.modelName !== "User") {
    return false;
  }

  if (targetsOnlyEmail(metadata.target)) {
    return true;
  }

  const driverError = metadata.driverAdapterError;
  const cause = isRecord(driverError) ? driverError.cause : undefined;
  const constraint = isRecord(cause) ? cause.constraint : undefined;

  return (
    isRecord(cause) &&
    cause.kind === "UniqueConstraintViolation" &&
    isRecord(constraint) &&
    targetsOnlyEmail(constraint.fields)
  );
}

function getDriverErrorCode(error: unknown): string | undefined {
  let cause: unknown;

  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    isRecord(error.meta)
  ) {
    const driverError = error.meta.driverAdapterError;
    cause = isRecord(driverError) ? driverError.cause : undefined;
  } else if (isRecord(error)) {
    cause = error.cause;
  }

  const originalCode = isRecord(cause) ? cause.originalCode : undefined;

  return typeof originalCode === "string" && /^[0-9A-Z]{5}$/u.test(originalCode)
    ? originalCode
    : undefined;
}

function getSafeErrorCode(error: unknown): string | undefined {
  const driverErrorCode = getDriverErrorCode(error);

  if (driverErrorCode !== undefined) {
    return driverErrorCode;
  }

  if (!isRecord(error) || typeof error.code !== "string") {
    return undefined;
  }

  return /^(?:P\d{4}|[0-9A-Z]{5})$/u.test(error.code)
    ? error.code
    : undefined;
}

function getSafeErrorType(
  error: unknown,
): RefreshCleanupFailure["errorType"] {
  if (!(error instanceof Error)) {
    return "Unknown";
  }

  switch (error.name) {
    case "PrismaClientKnownRequestError":
    case "PrismaClientUnknownRequestError":
    case "PrismaClientInitializationError":
    case "PrismaClientValidationError":
    case "TypeError":
    case "RangeError":
    case "ReferenceError":
    case "SyntaxError":
      return error.name;
    default:
      return "Error";
  }
}

export function getRefreshCleanupFailure(
  error: unknown,
): RefreshCleanupFailure {
  const driverErrorCode = getDriverErrorCode(error);
  const errorType =
    driverErrorCode !== undefined
      ? "DatabaseError"
      : getSafeErrorType(error);
  const errorCode = driverErrorCode ?? getSafeErrorCode(error);

  return errorCode === undefined ? { errorType } : { errorType, errorCode };
}

function isLockUnavailable(error: unknown): boolean {
  return getDriverErrorCode(error) === "55P03";
}

export const REFRESH_FAMILY_LOCK_NAME_PREFIX = "agora-core:refresh-family:v1:";

// The keyset cursor starts below every possible family UUID.
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

async function acquireRefreshFamilyLock(
  transaction: Prisma.TransactionClient,
  familyId: string,
): Promise<void> {
  const lockName = `${REFRESH_FAMILY_LOCK_NAME_PREFIX}${familyId}`;

  await transaction.$queryRaw<Array<{ acquired: number }>>`
    SELECT 1::integer AS "acquired"
    FROM pg_advisory_xact_lock(
      hashtextextended(${lockName}::text, 0::bigint)
    )
  `;
}

async function tryAcquireRefreshFamilyLock(
  transaction: Prisma.TransactionClient,
  familyId: string,
): Promise<boolean> {
  const lockName = `${REFRESH_FAMILY_LOCK_NAME_PREFIX}${familyId}`;
  const [result] = await transaction.$queryRaw<Array<{ acquired: boolean }>>`
    SELECT pg_try_advisory_xact_lock(
      hashtextextended(${lockName}::text, 0::bigint)
    ) AS "acquired"
  `;
  return result?.acquired ?? false;
}

interface LockedSessionUser {
  email: string | null;
  passwordHash: string | null;
}

async function lockSessionUser(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<LockedSessionUser | null> {
  // Shared locks preserve family concurrency while excluding D11 erasure.
  const users = await transaction.$queryRaw<LockedSessionUser[]>`
    SELECT email, password_hash AS "passwordHash"
    FROM users
    WHERE id = ${userId}::uuid
    FOR SHARE
  `;
  return users[0] ?? null;
}

async function lockSessionUserWithoutWaiting(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<LockedSessionUser | null> {
  // Cleanup is best-effort: any incompatible user-row lock wins immediately,
  // and cleanup retries on the next pass. D11 erasure is one such operation.
  const users = await transaction.$queryRaw<LockedSessionUser[]>`
    SELECT email, password_hash AS "passwordHash"
    FROM users
    WHERE id = ${userId}::uuid
    FOR SHARE NOWAIT
  `;
  return users[0] ?? null;
}

async function revokeActiveRefreshFamily(
  transaction: Prisma.TransactionClient,
  familyId: string,
  revokedAt: Date,
): Promise<void> {
  await transaction.refreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt },
  });
}

type DeleteExpiredRefreshFamilyResult = number | null | "busy";

async function deleteExpiredRefreshFamily(
  transaction: Prisma.TransactionClient,
  familyId: string,
  now: Date,
): Promise<DeleteExpiredRefreshFamilyResult> {
  const resolved = await transaction.$queryRaw<Array<{ userId: string }>>`
    SELECT user_id AS "userId"
    FROM refresh_tokens
    WHERE family_id = ${familyId}::uuid
    LIMIT 1
  `;

  if (resolved.length === 0) {
    return null;
  }

  let user: LockedSessionUser | null;

  try {
    user = await lockSessionUserWithoutWaiting(transaction, resolved[0].userId);
  } catch (error: unknown) {
    // Only NOWAIT contention is expected. The same SQLSTATE from any later
    // statement remains a genuine transaction failure.
    if (isLockUnavailable(error)) {
      return "busy";
    }
    throw error;
  }

  if (user === null) {
    return null;
  }

  if (!(await tryAcquireRefreshFamilyLock(transaction, familyId))) {
    return "busy";
  }

  const generations = await transaction.$queryRaw<
    Array<{ expiresAt: Date }>
  >`
    SELECT expires_at AS "expiresAt"
    FROM refresh_tokens
    WHERE family_id = ${familyId}::uuid
  `;

  if (
    generations.length === 0 ||
    generations.some(
      (generation) => now.getTime() < generation.expiresAt.getTime(),
    )
  ) {
    return null;
  }

  const deleted = await transaction.refreshToken.deleteMany({
    where: { familyId },
  });

  return deleted.count;
}

export function createAuthRepository(
  prisma: PrismaClient,
  currentTime: () => Date = () => new Date(),
): AuthRepository {
  return {
    async createPasswordUser(email, passwordHash) {
      const now = currentTime();

      try {
        return await prisma.user.create({
          data: {
            id: randomUUID(),
            email,
            passwordHash,
            createdAt: now,
            updatedAt: now,
          },
          select: { id: true, email: true },
        });
      } catch (error) {
        if (isEmailUniqueViolation(error)) {
          throw new EmailAlreadyExistsError({ cause: error });
        }

        throw error;
      }
    },
    async createRefreshSession(input) {
      return prisma.$transaction(
        async (transaction): Promise<CreateRefreshSessionResult> => {
          const user = await lockSessionUser(transaction, input.userId);

          // This operation is password-login-specific. Future OAuth session
          // creation must apply its own credential eligibility check.
          if (
            user === null ||
            user.email === null ||
            user.passwordHash === null
          ) {
            return "invalid-user";
          }

          await transaction.refreshToken.create({
            data: {
              id: input.id,
              userId: input.userId,
              familyId: input.familyId,
              tokenHash: input.tokenHash,
              expiresAt: input.expiresAt,
              revokedAt: null,
              createdAt: input.createdAt,
            },
          });
          return "created";
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    },
    findCredentialsByEmail(email) {
      return prisma.user.findUnique({
        where: { email },
        select: { id: true, passwordHash: true },
      });
    },
    findPublicUserById(userId) {
      return prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true },
      });
    },
    rotateRefreshSession(input) {
      return prisma.$transaction(
        async (transaction) => {
          const resolved = await transaction.refreshToken.findUnique({
            where: { tokenHash: input.tokenHash },
            select: { familyId: true, userId: true },
          });

          if (resolved === null) {
            return { kind: "invalid" } as const;
          }

          const user = await lockSessionUser(transaction, resolved.userId);

          if (user === null) {
            return { kind: "invalid" } as const;
          }

          await acquireRefreshFamilyLock(transaction, resolved.familyId);

          const token = await transaction.refreshToken.findUnique({
            where: { tokenHash: input.tokenHash },
            select: {
              id: true,
              userId: true,
              familyId: true,
              expiresAt: true,
              revokedAt: true,
              user: { select: { email: true } },
            },
          });

          if (
            token === null ||
            token.familyId !== resolved.familyId ||
            token.userId !== resolved.userId
          ) {
            return { kind: "invalid" } as const;
          }

          const rotatedAt = currentTime();

          if (token.revokedAt !== null) {
            await revokeActiveRefreshFamily(
              transaction,
              token.familyId,
              rotatedAt,
            );
            return {
              kind: "replay",
              familyId: token.familyId,
            } as const;
          }

          if (
            rotatedAt.getTime() >= token.expiresAt.getTime() ||
            token.user.email === null
          ) {
            if (token.user.email === null) {
              await revokeActiveRefreshFamily(
                transaction,
                token.familyId,
                rotatedAt,
              );
            }

            return { kind: "invalid" } as const;
          }

          const consumed = await transaction.refreshToken.updateMany({
            where: {
              id: token.id,
              tokenHash: input.tokenHash,
              familyId: token.familyId,
              revokedAt: null,
              expiresAt: { gt: rotatedAt },
              user: { email: { not: null } },
            },
            data: { revokedAt: rotatedAt },
          });

          if (consumed.count !== 1) {
            await revokeActiveRefreshFamily(
              transaction,
              token.familyId,
              rotatedAt,
            );
            return { kind: "invalid" } as const;
          }

          await transaction.refreshToken.create({
            data: {
              id: input.successor.id,
              userId: token.userId,
              familyId: token.familyId,
              tokenHash: input.successor.tokenHash,
              expiresAt: token.expiresAt,
              revokedAt: null,
              createdAt: rotatedAt,
            },
          });

          return {
            kind: "rotated",
            expiresAt: token.expiresAt,
            userId: token.userId,
          } as const;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    },
    async revokeRefreshFamily(input) {
      await prisma.$transaction(
        async (transaction) => {
          const resolved = await transaction.refreshToken.findUnique({
            where: { tokenHash: input.tokenHash },
            select: { familyId: true, userId: true },
          });

          if (resolved === null) {
            return;
          }

          const user = await lockSessionUser(transaction, resolved.userId);

          if (user === null) {
            return;
          }

          await acquireRefreshFamilyLock(transaction, resolved.familyId);

          const token = await transaction.refreshToken.findUnique({
            where: { tokenHash: input.tokenHash },
            select: { familyId: true, userId: true },
          });

          if (
            token === null ||
            token.familyId !== resolved.familyId ||
            token.userId !== resolved.userId
          ) {
            return;
          }

          await revokeActiveRefreshFamily(
            transaction,
            token.familyId,
            currentTime(),
          );
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    },
    async deleteExpiredRefreshFamilies(input) {
      // Candidates are selected in family_id order from a keyset cursor, and
      // only families where no generation outlives `now` are candidates. The
      // cursor keeps the drain cost linear instead of re-walking the live
      // families at the head of the index on every batch, and the HAVING
      // clause guarantees that every selected family can be deleted.
      const families = await prisma.$queryRaw<
        Array<{ userId: string; familyId: string }>
      >`
        SELECT user_id AS "userId", family_id AS "familyId"
        FROM refresh_tokens
        WHERE family_id > ${input.after ?? ZERO_UUID}::uuid
        GROUP BY family_id, user_id
        HAVING max(expires_at) <= ${input.now}
        ORDER BY family_id
        LIMIT ${input.batchSize}
      `;
      const summary: RefreshCleanupSummary = {
        processedFamilies: 0,
        deletedFamilies: 0,
        deletedGenerations: 0,
        busyFamilies: 0,
        failedFamilies: 0,
      };
      const failures: RefreshCleanupFailure[] = [];

      for (const family of families) {
        summary.processedFamilies += 1;

        let familyResult: DeleteExpiredRefreshFamilyResult;

        try {
          familyResult = await prisma.$transaction(
            (transaction) =>
              deleteExpiredRefreshFamily(
                transaction,
                family.familyId,
                input.now,
              ),
            { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
          );
        } catch (error: unknown) {
          summary.failedFamilies += 1;
          failures.push(getRefreshCleanupFailure(error));
          continue;
        }

        if (familyResult === "busy") {
          summary.busyFamilies += 1;
        } else if (familyResult !== null) {
          summary.deletedFamilies += 1;
          summary.deletedGenerations += familyResult;
        }
      }

      return {
        summary,
        failures,
        lastFamilyId:
          families.length > 0
            ? (families[families.length - 1]?.familyId ?? null)
            : null,
      };
    },
  };
}
