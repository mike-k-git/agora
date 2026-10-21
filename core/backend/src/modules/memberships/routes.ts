import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import type { MembershipSummary } from "./repository";
import type { MembershipsService } from "./service";

const detailErrorSchema = z.object({ detail: z.string() }).strict();

const organizationIdSchema = z.string().uuid();
const userIdSchema = z.string().uuid();
const unitIdSchema = z.string().uuid();
const membershipIdSchema = z.string().uuid();

const membershipTypeSchema = z.enum(["OWNER", "TENANT"]);

const assignMembershipBodySchema = z
  .object({
    userId: userIdSchema,
    unitId: unitIdSchema,
    role: membershipTypeSchema,
  })
  .strict();

const updateMembershipBodySchema = z
  .object({
    role: membershipTypeSchema.optional(),
    validTo: z.string().datetime().nullish(),
  })
  .strict()
  .refine(
    (body) => body.role !== undefined || body.validTo !== undefined,
    {
      message: "Provide at least one of role or validTo.",
      path: ["role"],
    },
  );

const membershipSchema = z
  .object({
    id: z.string().uuid(),
    unitId: z.string().uuid().nullable(),
    unitNumber: z.string().max(255).nullable(),
    userEmail: z.string().email().nullable(),
    accountActive: z.boolean(),
    type: membershipTypeSchema,
    validFrom: z.string().datetime().nullable(),
    validTo: z.string().datetime().nullable(),
    createdAt: z.string().datetime().nullable(),
  })
  .strict();

function serializeMembership(membership: MembershipSummary) {
  return {
    id: membership.id,
    unitId: membership.unitId,
    unitNumber: membership.unitNumber,
    userEmail: membership.userEmail,
    type: membership.type,
    accountActive: membership.accountActive,
    validFrom: membership.validFrom?.toISOString() ?? null,
    validTo: membership.validTo?.toISOString() ?? null,
    createdAt: membership.createdAt?.toISOString() ?? null,
  };
}

interface MembershipsRouteOptions {
  auth: AuthService;
  memberships: MembershipsService;
}

export const membershipsRoutes: FastifyPluginAsyncZod<
  MembershipsRouteOptions
> = async (app, { auth, memberships }) => {
  const authenticate = createAuthenticate(auth);

  app.post(
    "/organizations/:organizationId/memberships",
    {
      preHandler: authenticate,
      schema: {
        operationId: "assignOrganizationMembership",
        summary: "Assign a user to a unit",
        description:
          "Assigns a user to a unit with an owner or tenant role. The user must be an organization administrator.",
        tags: ["Memberships"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        body: assignMembershipBodySchema,
        response: {
          201: membershipSchema,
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

      const membership = await memberships.assignMembership(
        request.authentication.userId,
        request.params.organizationId,
        {
          userId: request.body.userId,
          unitId: request.body.unitId,
          role: request.body.role,
        },
      );

      return reply.code(201).send(serializeMembership(membership));
    },
  );

  app.patch(
    "/memberships/:membershipId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "updateOrganizationMembership",
        summary: "Update a membership",
        description:
          "Changes the role of a membership or ends it by setting validTo. The user must be an organization administrator.",
        tags: ["Memberships"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ membershipId: membershipIdSchema }).strict(),
        body: updateMembershipBodySchema,
        response: {
          200: membershipSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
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

      const membership = await memberships.updateMembership(
        request.authentication.userId,
        request.params.membershipId,
        {
          role: request.body.role,
          validTo:
            request.body.validTo === undefined
              ? undefined
              : request.body.validTo === null
                ? null
                : new Date(request.body.validTo),
        },
      );

      return serializeMembership(membership);
    },
  );
};
