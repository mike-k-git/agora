import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import type { OrganizationsRepository } from "../organizations/repository";
import { requireOrganizationAdmin } from "../organizations/service";
import {
  ActiveMembershipExistsError,
  InactiveMembershipTargetError,
  type MembershipsRepository,
  type MembershipSummary,
  type MembershipTypeValue,
} from "./repository";

export interface AssignMembershipInput {
  userId: string;
  unitId: string;
  role: MembershipTypeValue;
}

export interface UpdateMembershipInput {
  role?: MembershipTypeValue;
  validTo?: Date | null;
}

export interface MembershipsService {
  assignMembership(
    actorUserId: string,
    organizationId: string,
    input: AssignMembershipInput,
  ): Promise<MembershipSummary>;
  updateMembership(
    actorUserId: string,
    membershipId: string,
    input: UpdateMembershipInput,
  ): Promise<MembershipSummary>;
}

interface MembershipsServiceDependencies {
  repository: MembershipsRepository;
  organizations: OrganizationsRepository;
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

function userNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The user was not found.",
    statusCode: 404,
  });
}

function membershipNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The membership was not found.",
    statusCode: 404,
  });
}

function activeMembershipExists(cause?: unknown): ApplicationError {
  return new ApplicationError({
    detail: "You already hold an active membership for this unit.",
    statusCode: 409,
    cause,
  });
}

export function createMembershipsService({
  repository,
  organizations,
  createId = randomUUID,
  now = () => new Date(),
}: MembershipsServiceDependencies): MembershipsService {
  return {
    async assignMembership(actorUserId, organizationId, input) {
      await requireOrganizationAdmin(organizations, actorUserId, organizationId);

      const unit = await organizations.findUnit(input.unitId);

      if (unit === null || unit.organizationId !== organizationId) {
        throw unitNotFound();
      }

      if (!(await repository.userExists(input.userId))) {
        throw userNotFound();
      }

      const createdAt = now();

      try {
        return await repository.createMembership({
          actorUserId,
          id: createId(),
          userId: input.userId,
          organizationId,
          unitId: input.unitId,
          type: input.role,
          validFrom: createdAt,
          validTo: null,
          createdAt,
          updatedAt: createdAt,
        });
      } catch (error) {
        if (error instanceof InactiveMembershipTargetError) {
          throw userNotFound();
        }

        if (error instanceof ActiveMembershipExistsError) {
          throw activeMembershipExists(error);
        }

        throw error;
      }
    },
    async updateMembership(actorUserId, membershipId, input) {
      const membership = await repository.findMembershipById(membershipId);

      if (membership === null || membership.organizationId === null) {
        throw membershipNotFound();
      }

      await requireOrganizationAdmin(
        organizations,
        actorUserId,
        membership.organizationId,
      );

      try {
        const result = await repository.updateMembership(actorUserId, membershipId, {
          type: input.role,
          validTo: input.validTo,
          updatedAt: now(),
        });

        if (result.kind === "not-found") {
          throw membershipNotFound();
        }

        return result.membership;
      } catch (error) {
        if (error instanceof InactiveMembershipTargetError) {
          throw membershipNotFound();
        }

        if (error instanceof ActiveMembershipExistsError) {
          throw activeMembershipExists(error);
        }

        throw error;
      }
    },
  };
}
