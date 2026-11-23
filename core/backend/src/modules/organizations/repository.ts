import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  withActiveUserLifecycle,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";

export interface OrganizationSummary {
  id: string;
  name: string | null;
  address: string | null;
}

export interface UnitSummary {
  id: string;
  organizationId: string | null;
  name: string | null;
  number: string | null;
}

export interface UpdateOrganizationInput {
  name?: string;
  address?: string | null;
}

export interface CreateUnitInput {
  id: string;
  organizationId: string;
  name: string | null;
  number: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpdateUnitInput {
  name?: string;
  number?: string;
  updatedAt: Date;
}

export type DeleteUnitResult = "deleted" | "not-found" | "referenced";

export type DeleteOrganizationResult = "deleted" | "not-found" | "blocked";

export class UnitNumberExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super("A unit with this number already exists in the organization", options);
    this.name = "UnitNumberExistsError";
  }
}

export interface OrganizationsRepository {
  listVisibleOrganizations(userId: string): Promise<OrganizationSummary[]>;
  findVisibleOrganization(
    userId: string,
    organizationId: string,
  ): Promise<OrganizationSummary | null>;
  findOrganizationForAdmin(
    userId: string,
    organizationId: string,
  ): Promise<OrganizationSummary | null>;
  listUnits(organizationId: string): Promise<UnitSummary[]>;
  findUnit(unitId: string): Promise<UnitSummary | null>;
  createUnit(actorUserId: string, input: CreateUnitInput): Promise<UnitSummary>;
  updateOrganization(
    actorUserId: string,
    organizationId: string,
    input: UpdateOrganizationInput,
  ): Promise<OrganizationSummary | null>;
  updateUnit(
    actorUserId: string,
    unitId: string,
    input: UpdateUnitInput,
  ): Promise<UnitSummary | null>;
  deleteUnit(actorUserId: string, unitId: string): Promise<DeleteUnitResult>;
  deleteOrganization(
    actorUserId: string,
    organizationId: string,
  ): Promise<DeleteOrganizationResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function targetsOrganizationIdAndNumber(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.includes("organization_id") &&
    value.includes("number")
  );
}

function isUnitNumberUniqueViolation(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }

  const metadata = error.meta;

  if (!isRecord(metadata) || metadata.modelName !== "Unit") {
    return false;
  }

  if (targetsOrganizationIdAndNumber(metadata.target)) {
    return true;
  }

  const driverError = metadata.driverAdapterError;
  const cause = isRecord(driverError) ? driverError.cause : undefined;
  const constraint = isRecord(cause) ? cause.constraint : undefined;

  return (
    isRecord(cause) &&
    cause.kind === "UniqueConstraintViolation" &&
    isRecord(constraint) &&
    (constraint.name === "units_organization_id_number_key" ||
      targetsOrganizationIdAndNumber(constraint.fields))
  );
}

export function createOrganizationsRepository(
  prisma: PrismaClient,
  currentTime: () => Date = () => new Date(),
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): OrganizationsRepository {
  const visibleWhere = (userId: string) => {
    const now = currentTime();
    return {
      OR: [
        { organizationAdmins: { some: { userId } } },
        {
          memberships: {
            some: {
              userId,
              AND: [
                { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
                { OR: [{ validTo: null }, { validTo: { gt: now } }] },
              ],
            },
          },
        },
      ],
    };
  };

  return {
    listVisibleOrganizations(userId) {
      return prisma.organization.findMany({
        where: visibleWhere(userId),
        select: { id: true, name: true, address: true },
        orderBy: [{ name: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      });
    },
    findVisibleOrganization(userId, organizationId) {
      return prisma.organization.findFirst({
        where: { id: organizationId, ...visibleWhere(userId) },
        select: { id: true, name: true, address: true },
      });
    },
    findOrganizationForAdmin(userId, organizationId) {
      return prisma.organization.findFirst({
        where: { id: organizationId, organizationAdmins: { some: { userId } } },
        select: { id: true, name: true, address: true },
      });
    },
    listUnits(organizationId) {
      return prisma.unit.findMany({
        where: { organizationId },
        select: { id: true, organizationId: true, name: true, number: true },
        orderBy: [
          { number: { sort: "asc", nulls: "last" } },
          { name: { sort: "asc", nulls: "last" } },
          { id: "asc" },
        ],
      });
    },
    findUnit(unitId) {
      return prisma.unit.findUnique({
        where: { id: unitId },
        select: { id: true, organizationId: true, name: true, number: true },
      });
    },
    async createUnit(actorUserId, input) {
      try {
        return await withActiveUserLifecycle(
          prisma,
          actorUserId,
          (transaction) =>
            transaction.unit.create({
              data: {
                id: input.id,
                organizationId: input.organizationId,
                name: input.name,
                number: input.number,
                createdAt: input.createdAt,
                updatedAt: input.updatedAt,
              },
              select: {
                id: true,
                organizationId: true,
                name: true,
                number: true,
              },
            }),
          lifecycleTimeouts,
        );
      } catch (error) {
        if (isUnitNumberUniqueViolation(error)) {
          throw new UnitNumberExistsError({ cause: error });
        }

        throw error;
      }
    },
    async updateOrganization(actorUserId, organizationId, input) {
      try {
        return await withActiveUserLifecycle(
          prisma,
          actorUserId,
          (transaction) =>
            transaction.organization.update({
              where: { id: organizationId },
              data: {
                name: input.name,
                address: input.address,
                updatedAt: currentTime(),
              },
              select: { id: true, name: true, address: true },
            }),
          lifecycleTimeouts,
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ) {
          return null;
        }

        throw error;
      }
    },
    async updateUnit(actorUserId, unitId, input) {
      try {
        return await withActiveUserLifecycle(
          prisma,
          actorUserId,
          (transaction) =>
            transaction.unit.update({
              where: { id: unitId },
              data: {
                name: input.name,
                number: input.number,
                updatedAt: input.updatedAt,
              },
              select: {
                id: true,
                organizationId: true,
                name: true,
                number: true,
              },
            }),
          lifecycleTimeouts,
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ) {
          return null;
        }

        if (isUnitNumberUniqueViolation(error)) {
          throw new UnitNumberExistsError({ cause: error });
        }

        throw error;
      }
    },
    async deleteUnit(actorUserId, unitId) {
      return withActiveUserLifecycle(
        prisma,
        actorUserId,
        async (transaction) => {
          const referenced =
            (await transaction.membership.count({ where: { unitId } })) +
            (await transaction.invite.count({ where: { unitId } }));

          if (referenced > 0) {
            return "referenced" as const;
          }

          const deleted = await transaction.unit.deleteMany({
            where: { id: unitId },
          });

          return deleted.count === 1
            ? ("deleted" as const)
            : ("not-found" as const);
        },
        lifecycleTimeouts,
      );
    },
    // RFC.md "Organization deletion": only while no motion went past DRAFT.
    // Memberships are never deleted (RFC.md "Units"), and proposals and
    // clauses are records of the organization's life, so any of them blocks
    // the deletion. What is left is an empty shell: draft motions, invites,
    // units and admin assignments go with the organization, in one
    // transaction.
    async deleteOrganization(actorUserId, organizationId) {
      try {
        return await withActiveUserLifecycle(
          prisma,
          actorUserId,
          async (transaction) => {
            const where = { organizationId };
            const blockers =
              (await transaction.motion.count({
                where: {
                  organizationId,
                  OR: [{ status: null }, { status: { not: "DRAFT" } }],
                },
              })) +
              (await transaction.membership.count({ where })) +
              (await transaction.proposal.count({ where })) +
              (await transaction.clause.count({ where }));

            if (blockers > 0) {
              return "blocked" as const;
            }

            // RFC.md I1: a draft's attachment goes with the draft, unless
            // another motion still uses it. Read the ids first, delete the
            // drafts, then delete only the attachments no motion references
            // any more (an attachment shared with a surviving motion, in this
            // or another organization, stays). Only the row goes: no code
            // stores a file under `storage_key` yet; the feature that uploads
            // files must also delete them here.
            const draftAttachments = await transaction.motion.findMany({
              where: {
                organizationId,
                status: "DRAFT",
                attachmentId: { not: null },
              },
              select: { attachmentId: true },
            });
            const attachmentIds = [
              ...new Set(
                draftAttachments.flatMap(({ attachmentId }) =>
                  attachmentId === null ? [] : [attachmentId],
                ),
              ),
            ];

            await transaction.motion.deleteMany({
              where: { organizationId, status: "DRAFT" },
            });
            await transaction.attachment.deleteMany({
              where: { id: { in: attachmentIds }, motions: { none: {} } },
            });
            await transaction.invite.deleteMany({ where });
            await transaction.unit.deleteMany({ where });
            await transaction.organizationAdmin.deleteMany({ where });

            const deleted = await transaction.organization.deleteMany({
              where: { id: organizationId },
            });

            return deleted.count === 1
              ? ("deleted" as const)
              : ("not-found" as const);
          },
          lifecycleTimeouts,
        );
      } catch (error) {
        // A draft published between the count and the delete leaves a motion
        // the delete cannot remove; the transaction has rolled back.
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2003"
        ) {
          return "blocked";
        }

        throw error;
      }
    },
  };
}
