import { randomUUID } from "node:crypto";

import { ApplicationError } from "../../errors/application-error";
import type {
  OrganizationRequestsRepository,
  OrganizationRequestRecord,
  OrganizationRequestStatusValue,
} from "./repository";
import {
  InactiveOrganizationRequesterError,
  PendingOrganizationRequestExistsError,
} from "./repository";

export interface CreateOrganizationRequestInput {
  name: string;
  address?: string | null;
}

export interface ReviewOrganizationRequestInput {
  status: "APPROVED" | "REJECTED";
  rejectionReason?: string;
}

export interface OrganizationRequestsService {
  createRequest(
    userId: string,
    input: CreateOrganizationRequestInput,
  ): Promise<OrganizationRequestRecord>;
  listOwnRequests(userId: string): Promise<{
    items: OrganizationRequestRecord[];
    canRequestMore: boolean;
  }>;
  withdrawOwnRequest(userId: string, requestId: string): Promise<void>;
  listRequests(
    actorUserId: string,
    status: OrganizationRequestStatusValue,
  ): Promise<OrganizationRequestRecord[]>;
  reviewRequest(
    actorUserId: string,
    requestId: string,
    input: ReviewOrganizationRequestInput,
  ): Promise<OrganizationRequestRecord>;
}

interface OrganizationRequestsServiceDependencies {
  repository: OrganizationRequestsRepository;
  superUserIds: ReadonlySet<string>;
  createId?: () => string;
  now?: () => Date;
}

function superUserRequired(): ApplicationError {
  return new ApplicationError({
    detail: "Superuser permissions are required.",
    statusCode: 403,
  });
}

function pendingRequestExists(cause?: unknown): ApplicationError {
  return new ApplicationError({
    detail: "You already have a pending organization request.",
    statusCode: 409,
    cause,
  });
}

function rejectionReasonRequired(): ApplicationError {
  return new ApplicationError({
    detail: "A rejection reason is required when rejecting a request.",
    statusCode: 400,
  });
}

function requestNotFound(): ApplicationError {
  return new ApplicationError({
    detail: "The organization request was not found.",
    statusCode: 404,
  });
}

function alreadyReviewed(): ApplicationError {
  return new ApplicationError({
    detail: "The organization request has already been reviewed.",
    statusCode: 409,
  });
}

function requesterInactive(cause?: unknown): ApplicationError {
  return new ApplicationError({
    detail: "The organization requester is no longer active.",
    statusCode: 409,
    cause,
  });
}

export function createOrganizationRequestsService({
  repository,
  superUserIds,
  createId = randomUUID,
  now = () => new Date(),
}: OrganizationRequestsServiceDependencies): OrganizationRequestsService {
  const requireSuperUser = (actorUserId: string): void => {
    if (!superUserIds.has(actorUserId)) {
      throw superUserRequired();
    }
  };

  return {
    async createRequest(userId, input) {
      const createdAt = now();

      try {
        return await repository.createRequest({
          id: createId(),
          requesterUserId: userId,
          organizationName: input.name,
          address: input.address ?? null,
          createdAt,
          updatedAt: createdAt,
        });
      } catch (error) {
        if (error instanceof PendingOrganizationRequestExistsError) {
          throw pendingRequestExists(error);
        }

        throw error;
      }
    },
    async listOwnRequests(userId) {
      const items = await repository.listForRequester(userId);
      return { items, canRequestMore: !items.some((item) => item.status === "PENDING") };
    },
    async withdrawOwnRequest(userId, requestId) {
      const result = await repository.withdrawRequest(userId, requestId);

      if (result === "not-found") {
        throw requestNotFound();
      }

      if (result === "already-reviewed") {
        throw alreadyReviewed();
      }
    },
    async listRequests(actorUserId, status) {
      requireSuperUser(actorUserId);
      return repository.listRequests(status);
    },
    async reviewRequest(actorUserId, requestId, input) {
      requireSuperUser(actorUserId);

      if (input.status === "REJECTED" && (input.rejectionReason ?? "").trim() === "") {
        throw rejectionReasonRequired();
      }

      const reviewedAt = now();
      let result: Awaited<ReturnType<typeof repository.reviewRequest>>;

      try {
        result = await repository.reviewRequest(requestId, {
          status: input.status,
          reviewedByUserId: actorUserId,
          reviewedAt,
          rejectionReason:
            input.status === "REJECTED" ? input.rejectionReason ?? null : null,
          organizationId: input.status === "APPROVED" ? createId() : null,
          adminId: input.status === "APPROVED" ? createId() : null,
          createdAt: reviewedAt,
          updatedAt: reviewedAt,
        });
      } catch (error) {
        if (error instanceof InactiveOrganizationRequesterError) {
          throw requesterInactive(error);
        }

        throw error;
      }

      if (result.kind === "not-found") {
        throw requestNotFound();
      }

      if (result.kind === "already-reviewed") {
        throw alreadyReviewed();
      }

      return result.request;
    },
  };
}
