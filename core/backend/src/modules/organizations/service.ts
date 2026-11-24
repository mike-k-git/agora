import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import {
  UnitNumberExistsError,
  type OrganizationSummary,
  type OrganizationsRepository,
  type UnitSummary,
} from "./repository";

export interface OrganizationDetail extends OrganizationSummary {
  units: UnitSummary[];
}

export interface UpdateOrganizationInput {
  name?: string;
  address?: string | null;
}

export interface CreateUnitInput {
  number: string;
  name?: string;
}

export interface UpdateUnitInput {
  number?: string;
  name?: string;
}

export interface OrganizationsService {
  listVisibleOrganizations(userId: string): Promise<OrganizationSummary[]>;
  getVisibleOrganization(
    userId: string,
    organizationId: string,
  ): Promise<OrganizationDetail>;
  updateOrganization(
    userId: string,
    organizationId: string,
    input: UpdateOrganizationInput,
  ): Promise<OrganizationSummary>;
  createUnit(
    userId: string,
    organizationId: string,
    input: CreateUnitInput,
  ): Promise<UnitSummary>;
  updateUnit(
    userId: string,
    unitId: string,
    input: UpdateUnitInput,
  ): Promise<UnitSummary>;
  deleteUnit(userId: string, unitId: string): Promise<void>;
  deleteOrganization(userId: string, organizationId: string): Promise<void>;
}

interface OrganizationsServiceDependencies {
  repository: OrganizationsRepository;
  createId?: () => string;
  now?: () => Date;
}

function organizationNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The organization was not found.",
    statusCode: 404,
  });
}

function unitNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The unit was not found.",
    statusCode: 404,
  });
}

function unitNumberExists(cause?: unknown): ApplicationError {
  return new ApplicationError({
    detail: "A unit with this number already exists in the organization.",
    statusCode: 409,
    cause,
  });
}

function unitReferenced(): ApplicationError {
  return new ApplicationError({
    detail:
      "The unit cannot be deleted because it is referenced by memberships or invites.",
    statusCode: 409,
  });
}

function organizationNotEmpty(): ApplicationError {
  return new ApplicationError({
    detail:
      "The organization cannot be deleted because a motion went past draft, or it has memberships, proposals or clauses.",
    statusCode: 409,
  });
}

export async function requireOrganizationAdmin(
  repository: OrganizationsRepository,
  userId: string,
  organizationId: string,
): Promise<void> {
  const organization = await repository.findOrganizationForAdmin(
    userId,
    organizationId,
  );

  if (organization === null) {
    throw organizationNotFound();
  }
}

export function createOrganizationsService({
  repository,
  createId = randomUUID,
  now = () => new Date(),
}: OrganizationsServiceDependencies): OrganizationsService {
  return {
    listVisibleOrganizations(userId) {
      return repository.listVisibleOrganizations(userId);
    },
    async getVisibleOrganization(userId, organizationId) {
      const organization = await repository.findVisibleOrganization(
        userId,
        organizationId,
      );

      if (organization === null) {
        throw organizationNotFound();
      }

      const units = await repository.listUnits(organizationId);

      return { ...organization, units };
    },
    async updateOrganization(userId, organizationId, input) {
      await requireOrganizationAdmin(repository, userId, organizationId);

      const updated = await repository.updateOrganization(
        userId,
        organizationId,
        input,
      );

      if (updated === null) {
        throw organizationNotFound();
      }

      return updated;
    },
    async createUnit(userId, organizationId, input) {
      await requireOrganizationAdmin(repository, userId, organizationId);

      const createdAt = now();

      try {
        return await repository.createUnit(userId, {
          id: createId(),
          organizationId,
          name: input.name ?? null,
          number: input.number,
          createdAt,
          updatedAt: createdAt,
        });
      } catch (error) {
        if (error instanceof UnitNumberExistsError) {
          throw unitNumberExists(error);
        }

        throw error;
      }
    },
    async updateUnit(userId, unitId, input) {
      const unit = await repository.findUnit(unitId);

      if (unit === null || unit.organizationId === null) {
        throw unitNotFound();
      }

      await requireOrganizationAdmin(repository, userId, unit.organizationId);

      try {
        const updated = await repository.updateUnit(userId, unitId, {
          name: input.name,
          number: input.number,
          updatedAt: now(),
        });

        if (updated === null) {
          throw unitNotFound();
        }

        return updated;
      } catch (error) {
        if (error instanceof UnitNumberExistsError) {
          throw unitNumberExists(error);
        }

        throw error;
      }
    },
    async deleteUnit(userId, unitId) {
      const unit = await repository.findUnit(unitId);

      if (unit === null || unit.organizationId === null) {
        throw unitNotFound();
      }

      await requireOrganizationAdmin(repository, userId, unit.organizationId);

      const result = await repository.deleteUnit(userId, unitId);

      if (result === "not-found") {
        throw unitNotFound();
      }

      if (result === "referenced") {
        throw unitReferenced();
      }
    },
    async deleteOrganization(userId, organizationId) {
      await requireOrganizationAdmin(repository, userId, organizationId);

      const result = await repository.deleteOrganization(
        userId,
        organizationId,
      );

      if (result === "not-found") {
        throw organizationNotFound();
      }

      if (result === "blocked") {
        throw organizationNotEmpty();
      }
    },
  };
}
