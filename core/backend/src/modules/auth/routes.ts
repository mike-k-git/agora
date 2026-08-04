import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { ApplicationError } from "../../errors/application-error";
import { ACCESS_TOKEN_TTL_SECONDS } from "./access-token";
import {
  createAuthenticate,
  setInvalidTokenChallenge,
} from "./authenticate";
import type { AuthService } from "./service";

const emailSchema = z.string().trim().toLowerCase().email().max(255);
const passwordSchema = z.string().refine(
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

const loginResponseSchema = z
  .object({
    accessToken: z.string().min(1),
    tokenType: z.literal("Bearer"),
    expiresIn: z.literal(ACCESS_TOKEN_TTL_SECONDS),
  })
  .strict();

const detailErrorSchema = z.object({ detail: z.string() }).strict();

interface AuthRouteOptions {
  auth: AuthService;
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
          200: loginResponseSchema,
          400: detailErrorSchema,
          401: detailErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await auth.login(
        request.body.email,
        request.body.password,
      );

      reply.header("cache-control", "no-store");
      return {
        accessToken: result.accessToken,
        tokenType: "Bearer" as const,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      } as const;
    },
  );

  app.get(
    "/auth/me",
    {
      preHandler: authenticate,
      schema: {
        operationId: "getCurrentCoreUser",
        summary: "Get the authenticated user",
        tags: ["Authentication"],
        security: [{ CoreAccessToken: [] }],
        response: {
          200: userResponseSchema,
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
