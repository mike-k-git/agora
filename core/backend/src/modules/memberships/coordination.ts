import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import {
  configureUserLifecycleTransaction,
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  lockUserLifecycleShared,
  throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
  validateUserLifecycleTimeouts,
  type LockedLifecycleUser,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";

export const ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX =
  "agora-core:organization-memberships:v1:";

export async function acquireOrganizationMembershipLock(
  transaction: Prisma.TransactionClient,
  organizationId: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const lockName = `${ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX}${organizationId}`;

  if (mode === "shared") {
    await transaction.$queryRaw<Array<{ acquired: number }>>`
      SELECT 1::integer AS "acquired"
      FROM pg_advisory_xact_lock_shared(
        hashtextextended(${lockName}::text, 0::bigint)
      )
    `;
    return;
  }

  await transaction.$queryRaw<Array<{ acquired: number }>>`
    SELECT 1::integer AS "acquired"
    FROM pg_advisory_xact_lock(
      hashtextextended(${lockName}::text, 0::bigint)
    )
  `;
}

export async function lockUserLifecyclesShared(
  transaction: Prisma.TransactionClient,
  userIds: readonly string[],
): Promise<ReadonlyMap<string, LockedLifecycleUser | null>> {
  const users = new Map<string, LockedLifecycleUser | null>();
  for (const userId of [...new Set(userIds)].sort()) {
    users.set(userId, await lockUserLifecycleShared(transaction, userId));
  }
  return users;
}

export async function withOrganizationMembershipLock<T>(
  prisma: PrismaClient,
  organizationId: string,
  mode: "shared" | "exclusive",
  callback: (transaction: Prisma.TransactionClient) => Promise<T>,
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): Promise<T> {
  validateUserLifecycleTimeouts(lifecycleTimeouts);

  try {
    return await prisma.$transaction(
      async (transaction) => {
        await configureUserLifecycleTransaction(transaction, lifecycleTimeouts);
        await acquireOrganizationMembershipLock(
          transaction,
          organizationId,
          mode,
        );
        return callback(transaction);
      },
      USER_LIFECYCLE_TRANSACTION_OPTIONS,
    );
  } catch (error: unknown) {
    throwUserLifecycleTimeout(error);
  }
}
