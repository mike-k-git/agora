import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  InactiveUserError,
  isActiveLifecycleUser,
  withActiveUserLifecycle,
  withUserLifecycleLocks,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";

export type OrganizationRequestStatusValue = "PENDING" | "APPROVED" | "REJECTED";

export interface OrganizationRequestRecord {
  id: string;
  requesterUserId: string;
  organizationName: string;
  address: string | null;
  status: OrganizationRequestStatusValue;
  reviewedByUserId: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface CreateOrganizationRequestInput {
  id: string;
  requesterUserId: string;
  organizationName: string;
  address: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReviewOrganizationRequestInput {
  status: "APPROVED" | "REJECTED";
  reviewedByUserId: string;
  reviewedAt: Date;
  rejectionReason: string | null;
  organizationId: string | null;
  adminId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ReviewOrganizationRequestResult =
  | { kind: "reviewed"; request: OrganizationRequestRecord }
  | { kind: "not-found" }
  | { kind: "already-reviewed" };

export type WithdrawOrganizationRequestResult =
  "withdrawn" | "not-found" | "already-reviewed";

export class PendingOrganizationRequestExistsError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      "A pending organization request already exists for this user",
      options,
    );
    this.name = "PendingOrganizationRequestExistsError";
  }
}

export class InactiveOrganizationRequesterError extends Error {
  constructor() {
    super("The organization requester is not an active user");
    this.name = "InactiveOrganizationRequesterError";
  }
}

export interface OrganizationRequestsRepository {
  createRequest(
    input: CreateOrganizationRequestInput,
  ): Promise<OrganizationRequestRecord>;
  listForRequester(requesterUserId: string): Promise<OrganizationRequestRecord[]>;
  withdrawRequest(
    requesterUserId: string,
    requestId: string,
  ): Promise<WithdrawOrganizationRequestResult>;
  findRequestById(requestId: string): Promise<OrganizationRequestRecord | null>;
  listRequests(
    status: OrganizationRequestStatusValue,
  ): Promise<OrganizationRequestRecord[]>;
  reviewRequest(
    requestId: string,
    input: ReviewOrganizationRequestInput,
  ): Promise<ReviewOrganizationRequestResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPendingRequestViolation(error: unknown): boolean {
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
    return constraint.name === "organization_requests_pending_requester_key";
  }

  const fields = isRecord(constraint) ? constraint.fields : undefined;

  return (
    Array.isArray(fields) &&
    fields.length === 1 &&
    fields[0] === "requester_user_id"
  );
}

const requestSelect = {
  id: true,
  requesterUserId: true,
  organizationName: true,
  address: true,
  status: true,
  reviewedByUserId: true,
  reviewedAt: true,
  rejectionReason: true,
  createdAt: true,
  updatedAt: true,
} as const;

export function createOrganizationRequestsRepository(
  prisma: PrismaClient,
  lifecycleTimeouts: UserLifecycleTimeouts = DEFAULT_USER_LIFECYCLE_TIMEOUTS,
): OrganizationRequestsRepository {
  return {
    async createRequest(input) {
      try {
        return await withActiveUserLifecycle(
          prisma,
          input.requesterUserId,
          (transaction) =>
            transaction.organizationRequest.create({
              data: {
                id: input.id,
                requesterUserId: input.requesterUserId,
                organizationName: input.organizationName,
                address: input.address,
                status: "PENDING",
                createdAt: input.createdAt,
                updatedAt: input.updatedAt,
              },
              select: requestSelect,
            }),
          lifecycleTimeouts,
        );
      } catch (error) {
        if (isPendingRequestViolation(error)) {
          throw new PendingOrganizationRequestExistsError({ cause: error });
        }

        throw error;
      }
    },
    listForRequester(requesterUserId) {
      return withActiveUserLifecycle(
        prisma,
        requesterUserId,
        (transaction) =>
          transaction.organizationRequest.findMany({
            where: { requesterUserId },
            select: requestSelect,
            orderBy: [{ createdAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
          }),
        lifecycleTimeouts,
      );
    },
    withdrawRequest(requesterUserId, requestId) {
      return withActiveUserLifecycle(
        prisma,
        requesterUserId,
        async (transaction) => {
          const where = { id: requestId, requesterUserId };
          const deleted = await transaction.organizationRequest.deleteMany({
            where: { ...where, status: "PENDING" },
          });

          if (deleted.count === 1) {
            return "withdrawn";
          }

          const request = await transaction.organizationRequest.findFirst({
            where,
            select: { id: true },
          });
          return request === null ? "not-found" : "already-reviewed";
        },
        lifecycleTimeouts,
      );
    },
    findRequestById(requestId) {
      return prisma.organizationRequest.findUnique({
        where: { id: requestId },
        select: requestSelect,
      });
    },
    listRequests(status) {
      return prisma.organizationRequest.findMany({
        where: { status },
        select: requestSelect,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
    },
    async reviewRequest(requestId, input) {
      const pending =
        input.status === "APPROVED"
          ? await prisma.organizationRequest.findUnique({
              where: { id: requestId },
              select: { requesterUserId: true },
            })
          : null;
      const userIds =
        pending === null
          ? [input.reviewedByUserId]
          : [input.reviewedByUserId, pending.requesterUserId];

      return withUserLifecycleLocks(
        prisma,
        userIds,
        async (transaction, users) => {
          if (!isActiveLifecycleUser(users.get(input.reviewedByUserId))) {
            throw new InactiveUserError();
          }

          await transaction.superUser.upsert({
            where: { id: input.reviewedByUserId },
            create: { id: input.reviewedByUserId },
            update: {},
          });

          const claimed = await transaction.organizationRequest.updateMany({
            where: { id: requestId, status: "PENDING" },
            data: {
              status: input.status,
              reviewedByUserId: input.reviewedByUserId,
              reviewedAt: input.reviewedAt,
              rejectionReason: input.rejectionReason,
              updatedAt: input.updatedAt,
            },
          });

          if (claimed.count !== 1) {
            const request = await transaction.organizationRequest.findUnique({
              where: { id: requestId },
              select: { id: true },
            });

            return {
              kind:
                request === null
                  ? ("not-found" as const)
                  : ("already-reviewed" as const),
            };
          }

          if (
            input.status === "APPROVED" &&
            input.organizationId !== null &&
            input.adminId !== null
          ) {
            const request = await transaction.organizationRequest.findUnique({
              where: { id: requestId },
              select: requestSelect,
            });

            if (request === null) {
              return { kind: "not-found" as const };
            }

            if (!isActiveLifecycleUser(users.get(request.requesterUserId))) {
              throw new InactiveOrganizationRequesterError();
            }

            await transaction.organization.create({
              data: {
                id: input.organizationId,
                name: request.organizationName,
                address: request.address,
                createdAt: input.createdAt,
                updatedAt: input.updatedAt,
              },
            });
            await transaction.organizationAdmin.create({
              data: {
                id: input.adminId,
                userId: request.requesterUserId,
                organizationId: input.organizationId,
                createdAt: input.createdAt,
              },
            });

            return { kind: "reviewed" as const, request };
          }

          const reviewed = await transaction.organizationRequest.findUnique({
            where: { id: requestId },
            select: requestSelect,
          });

          if (reviewed === null) {
            return { kind: "not-found" as const };
          }

          return { kind: "reviewed" as const, request: reviewed };
        },
        lifecycleTimeouts,
      );
    },
  };
}
