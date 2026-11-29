import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import {
  INVITE_TOKEN_LENGTH,
  INVITE_TOKEN_PATTERN,
} from "./invitation-token";
import type { InviteRecord, MembershipRecord } from "./repository";
import type { InvitationsService } from "./service";

const detailErrorSchema = z.object({ detail: z.string() }).strict();

const organizationIdSchema = z.string().uuid();
const unitIdSchema = z.string().uuid();
const inviteIdSchema = z.string().uuid();

const inviteTokenSchema = z
  .string()
  .length(INVITE_TOKEN_LENGTH)
  .regex(INVITE_TOKEN_PATTERN)
  .describe("A 43-character unpadded base64url invite claim token");

const membershipTypeSchema = z.enum(["OWNER", "TENANT"]);

const createInviteBodySchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(255),
    unitId: unitIdSchema,
    role: membershipTypeSchema,
  })
  .strict();

const claimInviteBodySchema = z
  .object({ token: inviteTokenSchema })
  .strict();

const inviteSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    organizationId: z.string().uuid(),
    unitId: z.string().uuid(),
    role: membershipTypeSchema,
    status: z.enum(["PENDING", "CLAIMED", "REVOKED"]),
    expiresAt: z.string().datetime(),
    createdAt: z.string().datetime().nullable(),
  })
  .strict();

const createdInviteSchema = inviteSchema.extend({
  claimToken: inviteTokenSchema.describe(
    "The one-time claim credential, delivered to the invitee",
  ),
});

const membershipSchema = z
  .object({
    id: z.string().uuid(),
    unitId: z.string().uuid().nullable(),
    unitNumber: z.string().max(255).nullable(),
    userEmail: z.string().email().nullable(),
    userId: z.string().uuid().nullable(),
    accountActive: z.boolean(),
    type: membershipTypeSchema,
    validFrom: z.string().datetime().nullable(),
    validTo: z.string().datetime().nullable(),
    createdAt: z.string().datetime().nullable(),
  })
  .strict();

function serializeInvite(invite: InviteRecord) {
  return {
    id: invite.id,
    email: invite.email,
    organizationId: invite.organizationId,
    unitId: invite.unitId,
    role: invite.role,
    status: invite.status,
    expiresAt: invite.expiresAt.toISOString(),
    createdAt: invite.createdAt?.toISOString() ?? null,
  };
}

function serializeMembership(membership: MembershipRecord) {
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
    userId: membership.userId,
  };
}

interface InvitationsRouteOptions {
  auth: AuthService;
  invitations: InvitationsService;
}

export const invitationsRoutes: FastifyPluginAsyncZod<
  InvitationsRouteOptions
> = async (app, { auth, invitations }) => {
  const authenticate = createAuthenticate(auth);

  app.post(
    "/organizations/:organizationId/invites",
    {
      preHandler: authenticate,
      schema: {
        operationId: "createOrganizationInvite",
        summary: "Invite a resident to a unit",
        description:
          "Creates a pending invitation with a one-time claim token. The user must be an organization administrator.",
        tags: ["Invitations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        body: createInviteBodySchema,
        response: {
          201: createdInviteSchema,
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

      const invite = await invitations.createInvite(
        request.authentication.userId,
        request.params.organizationId,
        {
          email: request.body.email,
          unitId: request.body.unitId,
          role: request.body.role,
        },
      );

      return reply.code(201).send({
        ...serializeInvite(invite),
        claimToken: invite.claimToken,
      });
    },
  );

  app.get(
    "/organizations/:organizationId/invites",
    {
      preHandler: authenticate,
      schema: {
        operationId: "listOrganizationInvites",
        summary: "List organization invitations",
        description:
          "Lists all invitations of the organization. The user must be an organization administrator.",
        tags: ["Invitations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        response: {
          200: z.array(inviteSchema),
          401: detailErrorSchema,
          404: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const invites = await invitations.listInvites(
        request.authentication.userId,
        request.params.organizationId,
      );

      return invites.map(serializeInvite);
    },
  );

  app.delete(
    "/invites/:inviteId",
    {
      preHandler: authenticate,
      schema: {
        operationId: "revokeOrganizationInvite",
        summary: "Revoke a pending invitation",
        description:
          "Revokes a pending invitation. Revoking an already-revoked invitation is a no-op. The user must be an organization administrator.",
        tags: ["Invitations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ inviteId: inviteIdSchema }).strict(),
        response: {
          204: z.null(),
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

      await invitations.revokeInvite(
        request.authentication.userId,
        request.params.inviteId,
      );

      return reply.code(204).send(null);
    },
  );

  app.post(
    "/invites/claim",
    {
      preHandler: authenticate,
      schema: {
        operationId: "claimOrganizationInvite",
        summary: "Claim an invitation",
        description:
          "Claims a pending invitation for the caller's email address and creates their membership for the invited unit and role.",
        tags: ["Invitations"],
        security: [{ CoreAccessToken: [] }],
        body: claimInviteBodySchema,
        response: {
          200: membershipSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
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

      const membership = await invitations.claimInvite(
        request.authentication.userId,
        request.body.token,
      );

      return serializeMembership(membership);
    },
  );

  app.get(
    "/organizations/:organizationId/memberships",
    {
      preHandler: authenticate,
      schema: {
        operationId: "listOrganizationMemberships",
        summary: "List organization memberships",
        description:
          "Lists all memberships of the organization with unit and user details. The user must be an organization administrator.",
        tags: ["Invitations"],
        security: [{ CoreAccessToken: [] }],
        params: z.object({ organizationId: organizationIdSchema }).strict(),
        response: {
          200: z.array(membershipSchema),
          401: detailErrorSchema,
          404: detailErrorSchema,
        },
      },
    },
    async (request) => {
      if (request.authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const memberships = await invitations.listMemberships(
        request.authentication.userId,
        request.params.organizationId,
      );

      return memberships.map(serializeMembership);
    },
  );
};
