import { randomUUID } from "node:crypto";

import { getPostgresErrorCode } from "../../database/errors";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { parseProfilePatch, type ProfilePatch } from "./profile-input";
import {
  configureUserLifecycleTransaction,
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  lockUserLifecycleExclusive,
  lockUserLifecycleShared,
  lockUserLifecycleSharedWithoutWaiting,
  throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
  validateUserLifecycleTimeouts,
  type LockedLifecycleUser,
  type UserLifecycleTimeouts,
} from "./user-lifecycle";

export interface CredentialUser {
  id: string;
  passwordHash: string | null;
}

export interface PublicUser {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}

export interface UserMembershipRecord {
  membershipId: string;
  organizationId: string | null;
  organizationName: string | null;
  organizationAddress: string | null;
  unitId: string | null;
  unitNumber: string | null;
  type: "OWNER" | "TENANT";
}

export interface UserAdminRecord {
  organizationId: string | null;
  organizationName: string | null;
  organizationAddress: string | null;
}

export interface UserOrganizationAccess {
  memberships: UserMembershipRecord[];
  admins: UserAdminRecord[];
}

export interface EraseAccountInput {
  eventId: string;
  passwordHash: string;
  userId: string;
}

export interface AccountErasureCredentials extends CredentialUser {
  email: string | null;
}

// Ephemeral return value after commit, never stored in the event/outbox or
// serialized by the HTTP route. Capture the actual locked recipient and time.
export interface ErasedAccountNoticeContext {
  kind: "erased";
  recipient: string | null;
  erasedAt: Date;
}
export type EraseAccountResult = ErasedAccountNoticeContext | "not-authorized";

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

export interface AuthRepository extends AccountErasureRepository {
  updateNameParts(userId: string, patch: ProfilePatch): Promise<PublicUser | null>;
  createPasswordUser(email: string, passwordHash: string): Promise<PublicUser>;
  createRefreshSession(
    input: CreateRefreshSessionInput,
  ): Promise<CreateRefreshSessionResult>;
  findCredentialsByEmail(email: string): Promise<CredentialUser | null>;
  findPublicUserById(userId: string): Promise<PublicUser | null>;
  findUserOrganizationAccess(
    userId: string,
    now: Date,
  ): Promise<UserOrganizationAccess>;
  rotateRefreshSession(
    input: RotateRefreshSessionInput,
  ): Promise<RotateRefreshSessionResult>;
  revokeRefreshFamily(input: RevokeRefreshFamilyInput): Promise<void>;
  deleteExpiredRefreshFamilies(
    input: DeleteExpiredRefreshFamiliesInput,
  ): Promise<DeleteExpiredRefreshFamiliesResult>;
}

export interface AccountErasureRepository {
  eraseAccount(input: EraseAccountInput): Promise<EraseAccountResult>;
  findAccountErasureCredentials(userId: string): Promise<AccountErasureCredentials | null>;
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

function getSafeErrorCode(error: unknown): string | undefined {
  const driverErrorCode = getPostgresErrorCode(error);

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
  const driverErrorCode = getPostgresErrorCode(error);
  const errorType =
    driverErrorCode !== undefined
      ? "DatabaseError"
      : getSafeErrorType(error);
  const errorCode = driverErrorCode ?? getSafeErrorCode(error);

  return errorCode === undefined ? { errorType } : { errorType, errorCode };
}

function isLockUnavailable(error: unknown): boolean {
  return getPostgresErrorCode(error) === "55P03";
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
  lifecycleTimeouts: UserLifecycleTimeouts,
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

  await configureUserLifecycleTransaction(transaction, lifecycleTimeouts);

  let user: LockedLifecycleUser | null;

  try {
    user = await lockUserLifecycleSharedWithoutWaiting(
      transaction,
      resolved[0].userId,
    );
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
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): AuthRepository & AccountErasureRepository {
  validateUserLifecycleTimeouts(lifecycleTimeouts);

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
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
          },
        });
      } catch (error) {
        if (isEmailUniqueViolation(error)) {
          throw new EmailAlreadyExistsError({ cause: error });
        }

        throw error;
      }
    },
    async createRefreshSession(input) {
      try {
        return await prisma.$transaction(
          async (transaction): Promise<CreateRefreshSessionResult> => {
            await configureUserLifecycleTransaction(
              transaction,
              lifecycleTimeouts,
            );
            // Shared lifecycle lock always precedes any refresh-family lock.
            const user = await lockUserLifecycleShared(
              transaction,
              input.userId,
            );

            // This operation is password-login-specific. Future OAuth session
            // creation must apply its own credential eligibility check.
            if (
              user === null ||
              user.anonymizedAt !== null ||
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
          USER_LIFECYCLE_TRANSACTION_OPTIONS,
        );
      } catch (error: unknown) {
        throwUserLifecycleTimeout(error);
      }
    },
    findCredentialsByEmail(email) {
      return prisma.user.findUnique({
        where: { email },
        select: { id: true, passwordHash: true },
      });
    },
    findPublicUserById(userId) {
      return prisma.user.findFirst({
        where: { id: userId, anonymizedAt: null },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
        },
      });
    },
    async updateNameParts(userId, input) {
      const patch = parseProfilePatch(input);
      try {
        return await prisma.$transaction(async (transaction) => {
          await configureUserLifecycleTransaction(transaction, lifecycleTimeouts);
          // Same exclusive lifecycle row lock as erasure; never upgrade a shared
          // lock while another editor is also waiting to update this account.
          const active = await lockUserLifecycleExclusive(transaction, userId);
          if (active === null || active.anonymizedAt !== null || active.email === null) {
            return null;
          }
          const user = await transaction.user.findUniqueOrThrow({
            where: { id: userId },
            select: { id: true, email: true, firstName: true, lastName: true },
          });
          const changed = (patch.firstName !== undefined && patch.firstName !== user.firstName)
            || (patch.lastName !== undefined && patch.lastName !== user.lastName);
          if (!changed) {
            return user;
          }
          return transaction.user.update({
            where: { id: userId },
            data: { ...patch, updatedAt: currentTime() },
            select: { id: true, email: true, firstName: true, lastName: true },
          });
        }, USER_LIFECYCLE_TRANSACTION_OPTIONS);
      } catch (error: unknown) {
        throwUserLifecycleTimeout(error);
      }
    },
    async findUserOrganizationAccess(userId, now) {
      const [memberships, admins] = await Promise.all([
        prisma.membership.findMany({
          where: {
            userId,
            AND: [
              { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
              { OR: [{ validTo: null }, { validTo: { gt: now } }] },
            ],
          },
          select: {
            id: true,
            organizationId: true,
            unitId: true,
            type: true,
            organization: { select: { name: true, address: true } },
            unit: { select: { number: true } },
          },
        }),
        prisma.organizationAdmin.findMany({
          where: { userId },
          select: {
            organizationId: true,
            organization: { select: { name: true, address: true } },
          },
        }),
      ]);

      return {
        memberships: memberships.map((membership) => ({
          membershipId: membership.id,
          organizationId: membership.organizationId,
          organizationName: membership.organization?.name ?? null,
          organizationAddress: membership.organization?.address ?? null,
          unitId: membership.unitId,
          unitNumber: membership.unit?.number ?? null,
          type: membership.type,
        })),
        admins: admins.map((admin) => ({
          organizationId: admin.organizationId,
          organizationName: admin.organization?.name ?? null,
          organizationAddress: admin.organization?.address ?? null,
        })),
      };
    },
    async rotateRefreshSession(input) {
      try {
        return await prisma.$transaction(
          async (transaction) => {
            const resolved = await transaction.refreshToken.findUnique({
              where: { tokenHash: input.tokenHash },
              select: { familyId: true, userId: true },
            });

            if (resolved === null) {
              return { kind: "invalid" } as const;
            }

            await configureUserLifecycleTransaction(
              transaction,
              lifecycleTimeouts,
            );
            // Shared lifecycle lock always precedes the refresh-family lock.
            const user = await lockUserLifecycleShared(
              transaction,
              resolved.userId,
            );

            if (user === null || user.anonymizedAt !== null) {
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
                user: { select: { anonymizedAt: true } },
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
              token.user.anonymizedAt !== null
            ) {
              if (token.user.anonymizedAt !== null) {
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
                user: { anonymizedAt: null },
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
          USER_LIFECYCLE_TRANSACTION_OPTIONS,
        );
      } catch (error: unknown) {
        throwUserLifecycleTimeout(error);
      }
    },
    async revokeRefreshFamily(input) {
      try {
        await prisma.$transaction(
          async (transaction) => {
            const resolved = await transaction.refreshToken.findUnique({
              where: { tokenHash: input.tokenHash },
              select: { familyId: true, userId: true },
            });

            if (resolved === null) {
              return;
            }

            await configureUserLifecycleTransaction(
              transaction,
              lifecycleTimeouts,
            );
            // Shared lifecycle lock always precedes the refresh-family lock.
            const user = await lockUserLifecycleShared(
              transaction,
              resolved.userId,
            );

            if (user === null || user.anonymizedAt !== null) {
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
          USER_LIFECYCLE_TRANSACTION_OPTIONS,
        );
      } catch (error: unknown) {
        throwUserLifecycleTimeout(error);
      }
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
                lifecycleTimeouts,
              ),
            USER_LIFECYCLE_TRANSACTION_OPTIONS,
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
    findAccountErasureCredentials(userId) {
      return prisma.user.findFirst({
        where: { id: userId, anonymizedAt: null },
        select: { id: true, passwordHash: true, email: true },
      });
    },
    async eraseAccount(input) {
      try {
        return await prisma.$transaction(
          async (transaction): Promise<EraseAccountResult> => {
            await configureUserLifecycleTransaction(
              transaction,
              lifecycleTimeouts,
            );
            // Erasure takes only the exclusive user lifecycle lock. It never
            // takes a refresh-family lock or performs network I/O.
            const user = await lockUserLifecycleExclusive(
              transaction,
              input.userId,
            );

            if (
              user === null ||
              user.anonymizedAt !== null ||
              user.passwordHash !== input.passwordHash
            ) {
              return "not-authorized";
            }

            const erasedAt = currentTime();

            await transaction.user.update({
              where: { id: input.userId },
              data: {
                email: null,
                firstName: null,
                lastName: null,
                passwordHash: null,
                oauthProvider: null,
                oauthSubject: null,
                totpSecret: null,
                anonymizedAt: erasedAt,
                updatedAt: erasedAt,
              },
            });
            await transaction.refreshToken.deleteMany({
              where: { userId: input.userId },
            });
            await transaction.organizationAdmin.deleteMany({
              where: { userId: input.userId },
            });
            await transaction.invite.deleteMany({
              where: { claimedByUserId: input.userId },
            });
            await transaction.organizationRequest.deleteMany({
              where: { requesterUserId: input.userId },
            });
            await transaction.membership.updateMany({
              where: { userId: input.userId, validTo: null },
              data: { validTo: erasedAt, updatedAt: erasedAt },
            });
            // Retain notice/publication evidence like its membership history,
            // but erase personal read timing across ALL of this user's tenures,
            // including already-ended ones. Never clear another recipient.
            await transaction.notification.updateMany({
              where: { recipientMembership: { userId: input.userId }, readAt: { not: null } },
              data: { readAt: null },
            });
            await transaction.accountErasureEvent.create({
              data: {
                id: input.eventId,
                type: "core.account-erased.v1",
                schemaVersion: 1,
                subjectId: input.userId,
                erasedAt,
                delivery: {
                  create: {
                    status: "PENDING",
                    nextAttemptAt: erasedAt,
                    attemptCount: 0,
                  },
                },
              },
            });

            return { kind: "erased", recipient: user.email, erasedAt };
          },
          USER_LIFECYCLE_TRANSACTION_OPTIONS,
        );
      } catch (error: unknown) {
        throwUserLifecycleTimeout(error);
      }
    },
  };
}
