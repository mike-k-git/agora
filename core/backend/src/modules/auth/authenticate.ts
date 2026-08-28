import type { preHandlerHookHandler } from "fastify";

import { ApplicationError } from "../../errors/application-error";
import type { AuthService } from "./service";

const bearerChallenge = 'Bearer realm="agora-core"';
const invalidTokenChallenge = `${bearerChallenge}, error="invalid_token"`;

export interface AuthenticatedRequest {
  userId: string;
}

declare module "fastify" {
  interface FastifyRequest {
    authentication: AuthenticatedRequest | null;
  }
}

function notAuthenticated(): ApplicationError {
  return new ApplicationError({
    detail: "Not authenticated.",
    statusCode: 401,
  });
}

export function createAuthenticate(
  auth: AuthService,
): preHandlerHookHandler {
  return async (request, reply) => {
    const authorization = request.headers.authorization;
    const match =
      authorization === undefined
        ? null
        : /^Bearer +(\S+)$/iu.exec(authorization);

    if (match === null) {
      const challenge =
        authorization !== undefined && /^Bearer(?:\s|$)/iu.test(authorization)
          ? invalidTokenChallenge
          : bearerChallenge;
      reply.header("www-authenticate", challenge);
      throw notAuthenticated();
    }

    let userId: string;

    try {
      userId = await auth.verifyAccessToken(match[1]);
    } catch {
      reply.header("www-authenticate", invalidTokenChallenge);
      throw notAuthenticated();
    }

    const user = await auth.getCurrentUser(userId);

    if (user === null) {
      reply.header("www-authenticate", invalidTokenChallenge);
      throw notAuthenticated();
    }

    request.authentication = { userId };
  };
}

export function setInvalidTokenChallenge(reply: {
  header(name: string, value: string): unknown;
}): void {
  reply.header("www-authenticate", invalidTokenChallenge);
}
