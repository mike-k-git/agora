import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  InactiveUserError,
  isActiveLifecycleUser,
  withActiveUserLifecycle,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import {
  lockUserLifecyclesShared,
  withOrganizationMembershipLock,
} from "../memberships/coordination";
import { acquireMembershipIdentityLock } from "../memberships/repository";

export type MembershipTypeValue = "OWNER" | "TENANT";
export type InviteStatusValue = "PENDING" | "CLAIMED" | "REVOKED";

export interface InviteRecord {
  id: string;
  email: string;
  organizationId: string;
  unitId: string;
  role: MembershipTypeValue;
  tokenHash: string;
  status: InviteStatusValue;
  expiresAt: Date;
  claimedByUserId: string | null;
  claimedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface CreateInviteInput {
  actorUserId: string;
  id: string;
  email: string;
  organizationId: string;
  unitId: string;
  role: MembershipTypeValue;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface MembershipRecord {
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

export interface ClaimInviteInput {
  tokenHash: string;
  userId: string;
  membershipId: string;
  now: Date;
}

export type ClaimInviteResult =
  | { kind: "claimed"; membership: MembershipRecord }
  | { kind: "invalid" }
  | { kind: "unclaimable" }
  | { kind: "already-member" };

export type RevokeInviteResult =
  | "revoked"
  | "already-revoked"
  | "claimed"
  | "not-found";

export class PendingInviteExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      "A pending invite already exists for this email in the organization",
      options,
    );
    this.name = "PendingInviteExistsError";
  }
}

export class ActiveMembershipExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      "An active membership already exists for this user and unit",
      options,
    );
    this.name = "ActiveMembershipExistsError";
  }
}

export interface InvitationsRepository {
  createInvite(input: CreateInviteInput): Promise<InviteRecord>;
  findInviteById(inviteId: string): Promise<InviteRecord | null>;
  findInviteByTokenHash(tokenHash: string): Promise<InviteRecord | null>;
  listInvites(organizationId: string): Promise<InviteRecord[]>;
  revokeInvite(
    inviteId: string,
    revokedAt: Date,
    actorUserId: string,
  ): Promise<RevokeInviteResult>;
  listMemberships(organizationId: string): Promise<MembershipRecord[]>;
  claimInvite(input: ClaimInviteInput): Promise<ClaimInviteResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getConstraintName(error: unknown): string | undefined {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002" ||
    !isRecord(error.meta)
  ) {
    return undefined;
  }

  const driverError = error.meta.driverAdapterError;
  const cause = isRecord(driverError) ? driverError.cause : undefined;
  const constraint = isRecord(cause) ? cause.constraint : undefined;

  if (isRecord(constraint) && typeof constraint.name === "string") {
    return constraint.name;
  }

  const fields = isRecord(constraint) ? constraint.fields : undefined;
  const violatedFieldPair =
    Array.isArray(fields) &&
    fields.length === 2 &&
    fields.every((field) => typeof field === "string")
      ? (fields as [string, string]).join(",")
      : undefined;

  if (violatedFieldPair === "organization_id,email") {
    return "invites_organization_id_email_pending_key";
  }
  if (violatedFieldPair === "user_id,unit_id") {
    return "memberships_user_id_unit_id_active_key";
  }

  return undefined;
}

interface MembershipRow {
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
}

function toMembershipRecord(membership: MembershipRow): MembershipRecord {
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

export function createInvitationsRepository(
  prisma: PrismaClient,
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): InvitationsRepository {
  return {
    async createInvite(input) {
      try {
        const create = (transaction: Prisma.TransactionClient) =>
          transaction.invite.create({
            data: {
              id: input.id,
              email: input.email,
              organizationId: input.organizationId,
              unitId: input.unitId,
              role: input.role,
              tokenHash: input.tokenHash,
              status: "PENDING",
              expiresAt: input.expiresAt,
              claimedByUserId: null,
              claimedAt: null,
              revokedAt: null,
              createdAt: input.createdAt,
              updatedAt: input.updatedAt,
            },
          });

        return await withActiveUserLifecycle(
          prisma,
          input.actorUserId,
          create,
          lifecycleTimeouts,
        );
      } catch (error) {
        if (
          getConstraintName(error) === "invites_organization_id_email_pending_key"
        ) {
          throw new PendingInviteExistsError({ cause: error });
        }

        throw error;
      }
    },
    findInviteById(inviteId) {
      return prisma.invite.findUnique({ where: { id: inviteId } });
    },
    findInviteByTokenHash(tokenHash) {
      return prisma.invite.findUnique({ where: { tokenHash } });
    },
    listInvites(organizationId) {
      return prisma.invite.findMany({
        where: { organizationId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
    },
    async revokeInvite(inviteId, revokedAt, actorUserId) {
      const revoke = async (transaction: Prisma.TransactionClient) => {
        const revoked = await transaction.invite.updateMany({
          where: { id: inviteId, status: "PENDING" },
          data: { status: "REVOKED", revokedAt, updatedAt: revokedAt },
        });

        if (revoked.count === 1) {
          return "revoked" as const;
        }

        const invite = await transaction.invite.findUnique({
          where: { id: inviteId },
          select: { status: true },
        });

        if (invite === null) {
          return "not-found" as const;
        }

        return invite.status === "CLAIMED"
          ? ("claimed" as const)
          : ("already-revoked" as const);
      };

      return withActiveUserLifecycle(
        prisma,
        actorUserId,
        revoke,
        lifecycleTimeouts,
      );
    },
    async listMemberships(organizationId) {
      const memberships = await prisma.membership.findMany({
        where: { organizationId },
        select: membershipSelect,
        orderBy: [
          { unit: { number: { sort: "asc", nulls: "last" } } },
          { createdAt: "asc" },
        ],
      });

      return memberships.map(toMembershipRecord);
    },
    async claimInvite(input) {
      const identity = await prisma.invite.findUnique({
        where: { tokenHash: input.tokenHash },
        select: { organizationId: true },
      });
      if (identity === null) {
        return withActiveUserLifecycle(
          prisma,
          input.userId,
          async () => ({ kind: "invalid" as const }),
          lifecycleTimeouts,
        );
      }

      return withOrganizationMembershipLock(
        prisma,
        identity.organizationId,
        "exclusive",
        async (transaction): Promise<ClaimInviteResult> => {
          const users = await lockUserLifecyclesShared(transaction, [input.userId]);
          const user = users.get(input.userId);
          if (!isActiveLifecycleUser(user)) {
            throw new InactiveUserError();
          }

          const invite = await transaction.invite.findUnique({
            where: { tokenHash: input.tokenHash },
            select: {
              id: true,
              organizationId: true,
              email: true,
              unitId: true,
              role: true,
            },
          });

          if (
            invite === null ||
            invite.organizationId !== identity.organizationId
          ) {
            return { kind: "invalid" };
          }

          if (invite.email !== user.email) {
            return { kind: "unclaimable" };
          }

          await acquireMembershipIdentityLock(
            transaction,
            input.userId,
            invite.unitId,
          );

          const existingMembership = await transaction.membership.findFirst({
            where: {
              userId: input.userId,
              unitId: invite.unitId,
              OR: [{ validTo: null }, { validTo: { gt: input.now } }],
            },
            select: { id: true },
          });

          if (existingMembership !== null) {
            return { kind: "already-member" };
          }

          const claimed = await transaction.invite.updateMany({
            where: {
              id: invite.id,
              status: "PENDING",
              expiresAt: { gt: input.now },
              claimedByUserId: null,
            },
            data: {
              status: "CLAIMED",
              claimedByUserId: input.userId,
              claimedAt: input.now,
              updatedAt: input.now,
            },
          });

          if (claimed.count !== 1) {
            return { kind: "unclaimable" };
          }

          try {
            const membership = await transaction.membership.create({
              data: {
                id: input.membershipId,
                userId: input.userId,
                organizationId: invite.organizationId,
                unitId: invite.unitId,
                type: invite.role,
                validFrom: input.now,
                validTo: null,
                createdAt: input.now,
                updatedAt: input.now,
              },
              select: membershipSelect,
            });

            return { kind: "claimed", membership: toMembershipRecord(membership) };
          } catch (error) {
            if (
              getConstraintName(error) ===
              "memberships_user_id_unit_id_active_key"
            ) {
              return { kind: "already-member" };
            }

            throw error;
          }
        },
        lifecycleTimeouts,
      );
    },
  };
}
