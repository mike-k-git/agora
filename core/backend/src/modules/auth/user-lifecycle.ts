import { DATABASE_QUERY_TIMEOUT_MS } from "../../database/prisma";
import { getPostgresErrorCode } from "../../database/errors";
import { ApplicationError } from "../../errors/application-error";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";

export interface UserLifecycleTimeouts {
  lockTimeoutMs: number;
  statementTimeoutMs: number;
}

export interface LockedLifecycleUser {
  anonymizedAt: Date | null;
  email: string | null;
  passwordHash: string | null;
}

export const DEFAULT_USER_LIFECYCLE_TIMEOUTS: UserLifecycleTimeouts = {
  lockTimeoutMs: 3_000,
  statementTimeoutMs: 4_000,
};

export const USER_LIFECYCLE_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: DATABASE_QUERY_TIMEOUT_MS,
  timeout: 60_000,
} as const;

export class UserLifecycleTimeoutError extends ApplicationError {
  constructor(cause: unknown) {
    super({
      detail: "The request could not be completed. Please retry.",
      statusCode: 503,
      cause,
    });
    this.name = "UserLifecycleTimeoutError";
  }
}

export class InactiveUserError extends ApplicationError {
  constructor() {
    super({ detail: "Not authenticated.", statusCode: 401 });
    this.name = "InactiveUserError";
  }
}

export function isUserLifecycleTimeout(error: unknown): boolean {
  const code = getPostgresErrorCode(error);
  const isPrismaTransactionError =
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2028";
  const prismaReason = isPrismaTransactionError
    ? [
        error.message,
        typeof error.meta?.error === "string" ? error.meta.error : "",
      ].join(" ")
    : "";
  const prismaTimeoutMetadata =
    isPrismaTransactionError &&
    (typeof error.meta?.timeout === "number" ||
      typeof error.meta?.timeTaken === "number");
  return (
    code === "55P03" ||
    code === "57014" ||
    prismaTimeoutMetadata ||
    (isPrismaTransactionError &&
      /(?:expired transaction|timed?\s*out|timeout|given time)/iu.test(prismaReason))
  );
}

export function throwUserLifecycleTimeout(error: unknown): never {
  if (isUserLifecycleTimeout(error)) {
    throw new UserLifecycleTimeoutError(error);
  }

  throw error;
}

export function validateUserLifecycleTimeouts(
  timeouts: UserLifecycleTimeouts,
): void {
  if (
    !Number.isInteger(timeouts.lockTimeoutMs) ||
    timeouts.lockTimeoutMs <= 0 ||
    timeouts.lockTimeoutMs > DEFAULT_USER_LIFECYCLE_TIMEOUTS.lockTimeoutMs ||
    !Number.isInteger(timeouts.statementTimeoutMs) ||
    timeouts.statementTimeoutMs <= timeouts.lockTimeoutMs ||
    timeouts.statementTimeoutMs >
      DEFAULT_USER_LIFECYCLE_TIMEOUTS.statementTimeoutMs ||
    timeouts.statementTimeoutMs >= DATABASE_QUERY_TIMEOUT_MS
  ) {
    throw new Error(
      "User lifecycle timeouts must be positive integers with lockTimeoutMs " +
        `below statementTimeoutMs and statementTimeoutMs below ${DATABASE_QUERY_TIMEOUT_MS}`,
    );
  }
}

export async function configureUserLifecycleTransaction(
  transaction: Prisma.TransactionClient,
  timeouts: UserLifecycleTimeouts,
): Promise<void> {
  await transaction.$queryRaw<Array<{ configured: number }>>`
    SELECT 1::integer AS "configured",
           set_config(
             'lock_timeout',
             ${`${timeouts.lockTimeoutMs}ms`}::text,
             true
           ),
           set_config(
             'statement_timeout',
             ${`${timeouts.statementTimeoutMs}ms`}::text,
             true
           )
  `;
}

export async function withUserLifecycleLocks<T>(
  prisma: PrismaClient,
  userIds: readonly string[],
  callback: (
    transaction: Prisma.TransactionClient,
    users: ReadonlyMap<string, LockedLifecycleUser | null>,
  ) => Promise<T>,
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): Promise<T> {
  validateUserLifecycleTimeouts(lifecycleTimeouts);

  try {
    return await prisma.$transaction(
      async (transaction) => {
        await configureUserLifecycleTransaction(transaction, lifecycleTimeouts);

        const users = new Map<string, LockedLifecycleUser | null>();
        for (const userId of [...new Set(userIds)].sort()) {
          users.set(userId, await lockUserLifecycleShared(transaction, userId));
        }

        return callback(transaction, users);
      },
      USER_LIFECYCLE_TRANSACTION_OPTIONS,
    );
  } catch (error: unknown) {
    throwUserLifecycleTimeout(error);
  }
}

export function isActiveLifecycleUser(
  user: LockedLifecycleUser | null | undefined,
): user is LockedLifecycleUser {
  return user !== null && user !== undefined && user.anonymizedAt === null;
}

export async function withActiveUserLifecycle<T>(
  prisma: PrismaClient,
  userId: string,
  callback: (transaction: Prisma.TransactionClient) => Promise<T>,
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): Promise<T> {
  return withUserLifecycleLocks(
    prisma,
    [userId],
    async (transaction, users) => {
      if (!isActiveLifecycleUser(users.get(userId))) {
        throw new InactiveUserError();
      }

      return callback(transaction);
    },
    lifecycleTimeouts,
  );
}

export async function lockUserLifecycleShared(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<LockedLifecycleUser | null> {
  const users = await transaction.$queryRaw<LockedLifecycleUser[]>`
    SELECT anonymized_at AS "anonymizedAt",
           email,
           password_hash AS "passwordHash"
    FROM users
    WHERE id = ${userId}::uuid
    FOR SHARE
  `;
  return users[0] ?? null;
}

export async function lockUserLifecycleSharedWithoutWaiting(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<LockedLifecycleUser | null> {
  const users = await transaction.$queryRaw<LockedLifecycleUser[]>`
    SELECT anonymized_at AS "anonymizedAt",
           email,
           password_hash AS "passwordHash"
    FROM users
    WHERE id = ${userId}::uuid
    FOR SHARE NOWAIT
  `;
  return users[0] ?? null;
}

export async function lockUserLifecycleExclusive(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<LockedLifecycleUser | null> {
  const users = await transaction.$queryRaw<LockedLifecycleUser[]>`
    SELECT anonymized_at AS "anonymizedAt",
           email,
           password_hash AS "passwordHash"
    FROM users
    WHERE id = ${userId}::uuid
    FOR UPDATE
  `;
  return users[0] ?? null;
}
