import { Prisma, type PrismaClient } from "../../generated/prisma/client";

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
  createUnit(input: CreateUnitInput): Promise<UnitSummary>;
  updateOrganization(
    organizationId: string,
    input: UpdateOrganizationInput,
  ): Promise<OrganizationSummary | null>;
  updateUnit(unitId: string, input: UpdateUnitInput): Promise<UnitSummary | null>;
  deleteUnit(unitId: string): Promise<DeleteUnitResult>;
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
    constraint.name === "units_organization_id_number_key"
  );
}

export function createOrganizationsRepository(
  prisma: PrismaClient,
  currentTime: () => Date = () => new Date(),
): OrganizationsRepository {
  const visibleWhere = (userId: string) => ({
    OR: [
      { organizationAdmins: { some: { userId } } },
      {
        memberships: {
          some: {
            userId,
            OR: [{ validTo: null }, { validTo: { gt: currentTime() } }],
          },
        },
      },
    ],
  });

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
    async createUnit(input) {
      try {
        return await prisma.unit.create({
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
        });
      } catch (error) {
        if (isUnitNumberUniqueViolation(error)) {
          throw new UnitNumberExistsError({ cause: error });
        }

        throw error;
      }
    },
    async updateOrganization(organizationId, input) {
      try {
        return await prisma.organization.update({
          where: { id: organizationId },
          data: {
            name: input.name,
            address: input.address,
            updatedAt: currentTime(),
          },
          select: { id: true, name: true, address: true },
        });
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
    async updateUnit(unitId, input) {
      try {
        return await prisma.unit.update({
          where: { id: unitId },
          data: {
            name: input.name,
            number: input.number,
            updatedAt: input.updatedAt,
          },
          select: { id: true, organizationId: true, name: true, number: true },
        });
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
    async deleteUnit(unitId) {
      return prisma.$transaction(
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

          return deleted.count === 1 ? ("deleted" as const) : ("not-found" as const);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    },
  };
}