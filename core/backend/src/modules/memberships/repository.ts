import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  InactiveUserError,
  isActiveLifecycleUser,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import {
  lockUserLifecyclesShared,
  withOrganizationMembershipLock,
} from "./coordination";

export type MembershipTypeValue = "OWNER" | "TENANT";

export interface MembershipSummary {
  id: string;
  userId: string | null;
  organizationId: string | null;
  unitId: string | null;
  unitNumber: string | null;
  userEmail: string | null;
  accountActive: boolean;
  type: MembershipTypeValue;
  validFrom: Date | null;
  validTo: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface CreateMembershipInput {
  actorUserId: string;
  id: string;
  userId: string;
  organizationId: string;
  unitId: string;
  type: MembershipTypeValue;
  validFrom: Date;
  validTo: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpdateMembershipInput {
  type?: MembershipTypeValue;
  validTo?: Date | null;
  updatedAt: Date;
}

export type UpdateMembershipResult =
  | { kind: "updated"; membership: MembershipSummary }
  | { kind: "not-found" };

export class ActiveMembershipExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super("An active membership already exists for this user and unit", options);
    this.name = "ActiveMembershipExistsError";
  }
}

export class InactiveMembershipTargetError extends Error {
  constructor() {
    super("The membership target is not an active user");
    this.name = "InactiveMembershipTargetError";
  }
}

export const MEMBERSHIP_IDENTITY_LOCK_NAME_PREFIX =
  "agora-core:membership-identity:v1:";

export async function acquireMembershipIdentityLock(
  transaction: Prisma.TransactionClient,
  userId: string,
  unitId: string,
): Promise<void> {
  const lockName = `${MEMBERSHIP_IDENTITY_LOCK_NAME_PREFIX}${userId}:${unitId}`;

  await transaction.$queryRaw<Array<{ acquired: number }>>`
    SELECT 1::integer AS "acquired"
    FROM pg_advisory_xact_lock(
      hashtextextended(${lockName}::text, 0::bigint)
    )
  `;
}

export interface MembershipsRepository {
  createMembership(input: CreateMembershipInput): Promise<MembershipSummary>;
  findMembershipById(membershipId: string): Promise<MembershipSummary | null>;
  updateMembership(
    actorUserId: string,
    membershipId: string,
    input: UpdateMembershipInput,
  ): Promise<UpdateMembershipResult>;
  userExists(userId: string): Promise<boolean>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isActiveMembershipViolation(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002" ||
    !isRecord(error.meta)
  ) {
    return false;
  }

  const driverError = error.meta.driverAdapterError;
  const cause = isRecord(driverError) ? driverError.cause : undefined;
  const constraint = isRecord(cause) ? cause.constraint : undefined;

  if (isRecord(constraint) && typeof constraint.name === "string") {
    return constraint.name === "memberships_user_id_unit_id_active_key";
  }

  const fields = isRecord(constraint) ? constraint.fields : undefined;

  return (
    Array.isArray(fields) &&
    fields.length === 2 &&
    fields.every((field) => typeof field === "string") &&
    fields[0] === "user_id" &&
    fields[1] === "unit_id"
  );
}

const membershipSelect = {
  id: true,
  userId: true,
  organizationId: true,
  unitId: true,
  type: true,
  validFrom: true,
  validTo: true,
  createdAt: true,
  updatedAt: true,
  unit: { select: { number: true } },
  user: { select: { email: true, anonymizedAt: true } },
} as const;

type MembershipRow = {
  id: string;
  userId: string | null;
  organizationId: string | null;
  unitId: string | null;
  type: MembershipTypeValue;
  validFrom: Date | null;
  validTo: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  unit: { number: string | null } | null;
  user: { email: string | null; anonymizedAt: Date | null } | null;
};

function toMembershipSummary(membership: MembershipRow): MembershipSummary {
  return {
    id: membership.id,
    userId: membership.userId,
    organizationId: membership.organizationId,
    unitId: membership.unitId,
    unitNumber: membership.unit?.number ?? null,
    userEmail: membership.user?.email ?? null,
    accountActive: membership.user?.anonymizedAt === null,
    type: membership.type,
    validFrom: membership.validFrom,
    validTo: membership.validTo,
    createdAt: membership.createdAt,
    updatedAt: membership.updatedAt,
  };
}

export function createMembershipsRepository(
  prisma: PrismaClient,
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): MembershipsRepository {
  return {
    async createMembership(input) {
      try {
        return await withOrganizationMembershipLock(
          prisma,
          input.organizationId,
          "exclusive",
          async (transaction) => {
            const users = await lockUserLifecyclesShared(transaction, [
              input.actorUserId,
              input.userId,
            ]);
            if (!isActiveLifecycleUser(users.get(input.actorUserId))) {
              throw new InactiveUserError();
            }
            if (!isActiveLifecycleUser(users.get(input.userId))) {
              throw new InactiveMembershipTargetError();
            }

            await acquireMembershipIdentityLock(
              transaction,
              input.userId,
              input.unitId,
            );

            const active = await transaction.membership.findFirst({
              where: {
                userId: input.userId,
                unitId: input.unitId,
                OR: [{ validTo: null }, { validTo: { gt: input.validFrom } }],
              },
              select: { id: true },
            });

            if (active !== null) {
              throw new ActiveMembershipExistsError();
            }

            const membership = await transaction.membership.create({
              data: {
                id: input.id,
                userId: input.userId,
                organizationId: input.organizationId,
                unitId: input.unitId,
                type: input.type,
                validFrom: input.validFrom,
                validTo: input.validTo,
                createdAt: input.createdAt,
                updatedAt: input.updatedAt,
              },
              select: membershipSelect,
            });

            return toMembershipSummary(membership);
          },
          lifecycleTimeouts,
        );
      } catch (error) {
        if (
          error instanceof ActiveMembershipExistsError ||
          isActiveMembershipViolation(error)
        ) {
          throw new ActiveMembershipExistsError({ cause: error });
        }

        throw error;
      }
    },
    async findMembershipById(membershipId) {
      const membership = await prisma.membership.findUnique({
        where: { id: membershipId },
        select: membershipSelect,
      });

      return membership === null ? null : toMembershipSummary(membership);
    },
    async updateMembership(actorUserId, membershipId, input) {
      try {
        const target = await prisma.membership.findUnique({
          where: { id: membershipId },
          select: { organizationId: true, userId: true },
        });
        if (target === null || target.organizationId === null) {
          return { kind: "not-found" as const };
        }
        const targetUserId = target.userId;
        const userIds =
          targetUserId === null ? [actorUserId] : [actorUserId, targetUserId];

        return await withOrganizationMembershipLock(
          prisma,
          target.organizationId,
          "exclusive",
          async (transaction) => {
            const users = await lockUserLifecyclesShared(transaction, userIds);
            if (!isActiveLifecycleUser(users.get(actorUserId))) {
              throw new InactiveUserError();
            }
            if (
              targetUserId !== null &&
              !isActiveLifecycleUser(users.get(targetUserId))
            ) {
              throw new InactiveMembershipTargetError();
            }

            const current = await transaction.membership.findUnique({
              where: { id: membershipId },
              select: {
                organizationId: true,
                userId: true,
                unitId: true,
                validTo: true,
              },
            });

            if (
              current === null ||
              current.organizationId !== target.organizationId
            ) {
              return { kind: "not-found" as const };
            }

            if (current.userId !== null && current.unitId !== null) {
              await acquireMembershipIdentityLock(
                transaction,
                current.userId,
                current.unitId,
              );

              const nextValidTo =
                input.validTo === undefined ? current.validTo : input.validTo;

              if (nextValidTo === null || nextValidTo > input.updatedAt) {
                const active = await transaction.membership.findFirst({
                  where: {
                    id: { not: membershipId },
                    userId: current.userId,
                    unitId: current.unitId,
                    OR: [
                      { validTo: null },
                      { validTo: { gt: input.updatedAt } },
                    ],
                  },
                  select: { id: true },
                });

                if (active !== null) {
                  throw new ActiveMembershipExistsError();
                }
              }
            }

            try {
              const membership = await transaction.membership.update({
                where: { id: membershipId },
                data: {
                  type: input.type,
                  validTo: input.validTo,
                  updatedAt: input.updatedAt,
                },
                select: membershipSelect,
              });

              return {
                kind: "updated" as const,
                membership: toMembershipSummary(membership),
              };
            } catch (error) {
              if (isActiveMembershipViolation(error)) {
                throw new ActiveMembershipExistsError({ cause: error });
              }

              if (
                error instanceof Prisma.PrismaClientKnownRequestError &&
                error.code === "P2025"
              ) {
                return { kind: "not-found" as const };
              }

              throw error;
            }
          },
          lifecycleTimeouts,
        );
      } catch (error) {
        if (error instanceof ActiveMembershipExistsError) {
          throw new ActiveMembershipExistsError({ cause: error });
        }

        throw error;
      }
    },
    async userExists(userId) {
      return (
        (await prisma.user.findUnique({
          where: { id: userId, anonymizedAt: null },
          select: { id: true },
        })) !== null
      );
    },
  };
}
