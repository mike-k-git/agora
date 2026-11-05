import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { ApplicationError } from "../../errors/application-error";
import { ACCESS_TOKEN_TTL_SECONDS } from "./access-token";
import { profilePatchSchema } from "./profile-input";
import {
  createAuthenticate,
  setInvalidTokenChallenge,
} from "./authenticate";
import {
  REFRESH_CREDENTIAL_LENGTH,
  REFRESH_CREDENTIAL_PATTERN,
} from "./refresh-credential";
import {
  RefreshCredentialReplayError,
  type AuthService,
  type TokenBundleResult,
} from "./service";

export const emailSchema = z.string().trim().toLowerCase().email().max(255);
export const passwordSchema = z.string().refine(
  (password) => {
    if (!password.isWellFormed()) {
      return false;
    }

    const characterCount = Array.from(password).length;
    return characterCount >= 8 && characterCount <= 128;
  },
  "Password must contain between 8 and 128 characters",
).describe("8 to 128 Unicode characters, preserved exactly");

const credentialsSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
  })
  .strict();

const userResponseSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
  })
  .strict();

const currentUserMembershipResponseSchema = z
  .object({
    membershipId: z.string().uuid(),
    unitRole: z.enum(["OWNER", "TENANT"]),
    unit: z.string().max(255).nullable(),
    unitId: z.string().uuid().nullable(),
  })
  .strict();

const currentUserOrganizationResponseSchema = z
  .object({
    organizationId: z.string().uuid(),
    organizationName: z.string().max(255).nullable(),
    organizationAddress: z.string().max(255).nullable(),
    isAdmin: z.boolean(),
    memberships: z.array(currentUserMembershipResponseSchema),
  })
  .strict();

const currentUserResponseSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().refine((value) => Array.from(value).length <= 511).nullable(),
    firstName: z.string().nullable(),
    lastName: z.string().nullable(),
    email: z.string().email(),
    organizations: z.array(currentUserOrganizationResponseSchema),
  })
  .strict();

const refreshCredentialSchema = z
  .string()
  .length(REFRESH_CREDENTIAL_LENGTH)
  .regex(REFRESH_CREDENTIAL_PATTERN)
  .describe("A 43-character unpadded base64url refresh credential");

const refreshRequestSchema = z
  .object({ refreshToken: refreshCredentialSchema })
  .strict();

const accountErasureRequestSchema = z
  .object({ password: passwordSchema })
  .strict();

const tokenBundleResponseSchema = z
  .object({
    accessToken: z.string().min(1),
    refreshToken: refreshCredentialSchema,
    tokenType: z.literal("Bearer"),
    expiresIn: z.literal(ACCESS_TOKEN_TTL_SECONDS),
    refreshExpiresAt: z.string().datetime(),
  })
  .strict()
  .meta({
    headers: {
      "Cache-Control": {
        description: "Prevents storage of issued credentials.",
        type: "string",
        enum: ["no-store"],
      },
    },
  });

const detailErrorSchema = z.object({ detail: z.string() }).strict();

const accountErasureResponseSchema = z.null().meta({
  headers: {
    "Cache-Control": {
      description: "Prevents storage of the account-erasure response.",
      type: "string",
      enum: ["no-store"],
    },
  },
});

interface AuthRouteOptions {
  auth: AuthService;
}

function serializeTokenBundle(result: TokenBundleResult) {
  return {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
    tokenType: "Bearer" as const,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    refreshExpiresAt: result.refreshExpiresAt.toISOString(),
  } as const;
}

export const authRoutes: FastifyPluginAsyncZod<AuthRouteOptions> = async (
  app,
  { auth },
) => {
  const authenticate = createAuthenticate(auth);

  app.post(
    "/auth/register",
    {
      schema: {
        operationId: "registerCoreUser",
        summary: "Register a password user",
        description:
          "Creates a Core user without creating memberships or starting a session.",
        tags: ["Authentication"],
        body: credentialsSchema,
        response: {
          201: userResponseSchema,
          400: detailErrorSchema,
          409: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await auth.register(
        request.body.email,
        request.body.password,
      );

      return reply.code(201).send(user);
    },
  );

  app.post(
    "/auth/login",
    {
      schema: {
        operationId: "loginCoreUser",
        summary: "Log in with an email and password",
        tags: ["Authentication"],
        body: credentialsSchema,
        response: {
          200: tokenBundleResponseSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          503: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await auth.login(
        request.body.email,
        request.body.password,
      );

      reply.header("cache-control", "no-store");
      return serializeTokenBundle(result);
    },
  );

  app.post(
    "/auth/refresh",
    {
      schema: {
        operationId: "refreshCoreSession",
        summary: "Rotate a Core refresh credential",
        description:
          "Consumes one refresh generation and returns a successor with the family's fixed expiry.",
        tags: ["Authentication"],
        body: refreshRequestSchema,
        response: {
          200: tokenBundleResponseSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          503: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      try {
        const result = await auth.refresh(request.body.refreshToken);
        reply.header("cache-control", "no-store");
        return serializeTokenBundle(result);
      } catch (error) {
        if (error instanceof RefreshCredentialReplayError) {
          request.log.warn(
            {
              event: "refresh_credential_replay",
              familyId: error.familyId,
              requestId: request.id,
            },
            "Refresh credential replay detected",
          );
        }

        throw error;
      }
    },
  );

  app.post(
    "/auth/logout",
    {
      schema: {
        operationId: "logoutCoreSession",
        summary: "Log out the current Core session family",
        description:
          "Idempotently revokes only the refresh family identified by the supplied credential.",
        tags: ["Authentication"],
        body: refreshRequestSchema,
        response: {
          204: z.null(),
          400: detailErrorSchema,
          503: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      await auth.logout(request.body.refreshToken);
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/auth/account-erasure",
    {
      preHandler: authenticate,
      schema: {
        operationId: "eraseCoreAccount",
        summary: "Erase the authenticated Core account",
        description:
          "Pseudonymizes the authenticated password-backed account and durably queues its VMS erasure event.",
        tags: ["Authentication"],
        security: [{ CoreAccessToken: [] }],
        body: accountErasureRequestSchema,
        response: {
          204: accountErasureResponseSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
          503: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const authentication = request.authentication;

      if (authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      await auth.eraseAccount(authentication.userId, request.body.password);
      reply.header("cache-control", "no-store");
      return reply.code(204).send(null);
    },
  );

  app.patch("/auth/me", {
    onRequest: async (_request, reply) => {
      reply.header("cache-control", "no-store");
    },
    preHandler: authenticate,
    schema: {
      operationId: "updateCurrentCoreUser",
      summary: "Update the authenticated user's name parts",
      description: "Only supplied name parts change. Concurrent overlapping edits use the last committed value.",
      tags: ["Authentication"],
      security: [{ CoreAccessToken: [] }],
      body: profilePatchSchema,
      response: {
        200: currentUserResponseSchema,
        400: detailErrorSchema,
        401: detailErrorSchema,
        500: detailErrorSchema,
        503: detailErrorSchema,
      },
    },
  }, async (request, reply) => {
    const authentication = request.authentication;
    if (authentication === null) {
      throw new Error("Authentication pre-handler did not set request identity");
    }
    const user = await auth.updateCurrentUser(authentication.userId, request.body);
    if (user === null) {
      setInvalidTokenChallenge(reply);
      throw new ApplicationError({ detail: "Not authenticated.", statusCode: 401 });
    }
    return user;
  });

  app.get(
    "/auth/me",
    {
      onRequest: async (_request, reply) => {
        reply.header("cache-control", "no-store");
      },
      preHandler: authenticate,
      schema: {
        operationId: "getCurrentCoreUser",
        summary: "Get the authenticated user",
        tags: ["Authentication"],
        security: [{ CoreAccessToken: [] }],
        response: {
          200: currentUserResponseSchema,
          401: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const authentication = request.authentication;

      if (authentication === null) {
        throw new Error(
          "Authentication pre-handler did not set request identity",
        );
      }

      const user = await auth.getCurrentUser(authentication.userId);

      if (user === null) {
        setInvalidTokenChallenge(reply);
        throw new ApplicationError({
          detail: "Not authenticated.",
          statusCode: 401,
        });
      }

      return user;
    },
  );
};
