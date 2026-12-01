import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import type { OrganizationRequestRecord } from "./repository";
import type { OrganizationRequestsService } from "./service";

const detailErrorSchema = z.object({ detail: z.string() }).strict();

const requestIdSchema = z.string().uuid();

const organizationRequestStatusSchema = z.enum(["PENDING", "APPROVED", "REJECTED"]);

const createOrganizationRequestBodySchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    address: z.string().trim().max(255).nullish(),
  })
  .strict();

const reviewOrganizationRequestBodySchema = z
  .object({
    status: z.enum(["APPROVED", "REJECTED"]),
    rejectionReason: z.string().trim().max(2_000).nullish(),
  })
  .strict()
  .refine(
    (body) => body.status === "APPROVED" || (body.rejectionReason ?? "") !== "",
    {
      message: "A rejection reason is required when rejecting a request.",
      path: ["rejectionReason"],
    },
  );

const organizationRequestSchema = z
  .object({
    id: z.string().uuid(),
    requesterUserId: z.string().uuid(),
    organizationName: z.string().max(255),
    address: z.string().max(255).nullable(),
    status: organizationRequestStatusSchema,
    reviewedByUserId: z.string().uuid().nullable(),
    reviewedAt: z.string().datetime().nullable(),
    rejectionReason: z.string().max(2_000).nullable(),
    createdAt: z.string().datetime().nullable(),
    updatedAt: z.string().datetime().nullable(),
  })
  .strict();

const ownOrganizationRequestSchema = organizationRequestSchema.pick({
  id: true,
  organizationName: true,
  address: true,
  status: true,
  rejectionReason: true,
  createdAt: true,
});

function serializeRequest(request: OrganizationRequestRecord) {
  return {
    id: request.id,
    requesterUserId: request.requesterUserId,
    organizationName: request.organizationName,
    address: request.address,
    status: request.status,
    reviewedByUserId: request.reviewedByUserId,
    reviewedAt: request.reviewedAt?.toISOString() ?? null,
    rejectionReason: request.rejectionReason,
    createdAt: request.createdAt?.toISOString() ?? null,
    updatedAt: request.updatedAt?.toISOString() ?? null,
  };
}

interface OrganizationRequestsRouteOptions {
  auth: AuthService;
  organizationRequests: OrganizationRequestsService;
}

export const organizationRequestsRoutes: FastifyPluginAsyncZod<
  OrganizationRequestsRouteOptions
> = async (app, { auth, organizationRequests }) => {
  const authenticate = createAuthenticate(auth);

  app.post(
    "/organizations/requests",
    {
      preHandler: authenticate,
      schema: {
        operationId: "createCoreOrganizationRequest",
        summary: "Request an organization",
        description:
          "Submits an organization registration request. The requester becomes the first administrator once a superuser approves it.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        body: createOrganizationRequestBodySchema,
        response: {
          201: organizationRequestSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const organizationRequest = await organizationRequests.createRequest(
        request.authentication.userId,
        {
          name: request.body.name,
          address: request.body.address ?? null,
        },
      );

      return reply.code(201).send(serializeRequest(organizationRequest));
    },
  );

  app.get(
    "/organizations/requests/mine",
    {
      onRequest: async (_request, reply) => {
        reply.header("cache-control", "private, no-store").header("vary", "Authorization");
      },
      preHandler: authenticate,
      schema: {
        operationId: "listOwnCoreOrganizationRequests",
        summary: "List your organization requests",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        querystring: z.strictObject({}),
        response: {
          200: z.strictObject({
            items: z.array(ownOrganizationRequestSchema),
            canRequestMore: z.boolean(),
          }),
          400: detailErrorSchema,
          401: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const { items, canRequestMore } = await organizationRequests.listOwnRequests(
        request.authentication.userId,
      );

      return {
        items: items.map(({ id, organizationName, address, status, rejectionReason, createdAt }) => ({
          id,
          organizationName,
          address,
          status,
          rejectionReason,
          createdAt: createdAt?.toISOString() ?? null,
        })),
        canRequestMore,
      };
    },
  );

  app.delete(
    "/organizations/requests/:requestId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "withdrawOwnCoreOrganizationRequest",
        summary: "Withdraw your pending organization request",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ requestId: requestIdSchema }).strict(),
        response: {
          204: z.null(),
          400: detailErrorSchema,
          401: detailErrorSchema,
          404: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      await organizationRequests.withdrawOwnRequest(
        request.authentication.userId,
        request.params.requestId,
      );

      return reply.code(204).send(null);
    },
  );

  app.get(
    "/organization-requests",
    {
      preHandler: authenticate,
      schema: {
        operationId: "listCoreOrganizationRequests",
        summary: "List organization requests",
        description:
          "Lists organization registration requests. Requires superuser permissions.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        querystring: z
          .object({
            status: organizationRequestStatusSchema.default("PENDING"),
          })
          .strict(),
        response: {
          200: z.array(organizationRequestSchema),
          401: detailErrorSchema,
          403: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const requests = await organizationRequests.listRequests(
        request.authentication.userId,
        request.query.status,
      );

      return requests.map(serializeRequest);
    },
  );

  app.patch(
    "/organization-requests/:requestId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "reviewCoreOrganizationRequest",
        summary: "Review an organization request",
        description:
          "Approves or rejects an organization registration request. Approval creates the organization and makes the requester its first administrator. Requires superuser permissions.",
        tags: ["Organizations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ requestId: requestIdSchema }).strict(),
        body: reviewOrganizationRequestBodySchema,
        response: {
          200: organizationRequestSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          403: detailErrorSchema,
          404: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const organizationRequest = await organizationRequests.reviewRequest(
        request.authentication.userId,
        request.params.requestId,
        {
          status: request.body.status,
          rejectionReason: request.body.rejectionReason ?? undefined,
        },
      );

      return serializeRequest(organizationRequest);
    },
  );
};
