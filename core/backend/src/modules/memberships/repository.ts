import { Prisma, type PrismaClient } from "../../generated/prisma/client";

export type MembershipTypeValue = "OWNER" | "TENANT";

export interface MembershipSummary {
  id: string;
  userId: string | null;
  organizationId: string | null;
  unitId: string | null;
  unitNumber: string | null;
  userEmail: string | null;
  type: MembershipTypeValue | null;
  validFrom: Date | null;
  validTo: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface CreateMembershipInput {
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

export interface MembershipsRepository {
  createMembership(input: CreateMembershipInput): Promise<MembershipSummary>;
  findMembershipById(membershipId: string): Promise<MembershipSummary | null>;
  updateMembership(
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
  user: { select: { email: true } },
} as const;

type MembershipRow = {
  id: string;
  userId: string | null;
  organizationId: string | null;
  unitId: string | null;
  type: MembershipTypeValue | null;
  validFrom: Date | null;
  validTo: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  unit: { number: string | null } | null;
  user: { email: string | null } | null;
};

function toMembershipSummary(membership: MembershipRow): MembershipSummary {
  return {
    id: membership.id,
    userId: membership.userId,
    organizationId: membership.organizationId,
    unitId: membership.unitId,
    unitNumber: membership.unit?.number ?? null,
    userEmail: membership.user?.email ?? null,
    type: membership.type,
    validFrom: membership.validFrom,
    validTo: membership.validTo,
    createdAt: membership.createdAt,
    updatedAt: membership.updatedAt,
  };
}

export function createMembershipsRepository(
  prisma: PrismaClient,
): MembershipsRepository {
  return {
    async createMembership(input) {
      try {
        const membership = await prisma.membership.create({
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
      } catch (error) {
        if (isActiveMembershipViolation(error)) {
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
    async updateMembership(membershipId, input) {
      try {
        const membership = await prisma.membership.update({
          where: { id: membershipId },
          data: {
            type: input.type,
            validTo: input.validTo,
            updatedAt: input.updatedAt,
          },
          select: membershipSelect,
        });

        return { kind: "updated" as const, membership: toMembershipSummary(membership) };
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
    async userExists(userId) {
      return (
        (await prisma.user.findUnique({
          where: { id: userId },
          select: { id: true },
        })) !== null
      );
    },
  };
}
