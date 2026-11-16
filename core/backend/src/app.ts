import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from "@fastify/type-provider-zod";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyServerOptions,
} from "fastify";

import type { DatabaseHealthClient } from "./database/prisma";
import { ApplicationError } from "./errors/application-error";
import { getSafeErrorMetadata, safeRequestLogger } from "./middleware/log-safety";
import {
  createRequestId,
  registerRequestIdHeader,
} from "./middleware/request-id";
import { authRoutes } from "./modules/auth/routes";
import type { AuthService } from "./modules/auth/service";
import { healthRoutes } from "./modules/health";
import { invitationsRoutes } from "./modules/invitations/routes";
import type { InvitationsService } from "./modules/invitations/service";
import { membershipsRoutes } from "./modules/memberships/routes";
import type { MembershipsService } from "./modules/memberships/service";
import { organizationRequestsRoutes } from "./modules/organization-requests/routes";
import type { OrganizationRequestsService } from "./modules/organization-requests/service";
import { organizationsRoutes } from "./modules/organizations/routes";
import type { OrganizationsService } from "./modules/organizations/service";
import { motionCatalogRoutes } from "./modules/motions/catalog-routes";
import type { MotionCatalogService } from "./modules/motions/catalog-service";
import { motionPublicationRoutes } from "./modules/motions/publication-routes";
import type { MotionPublicationService } from "./modules/motions/publication-service";
import { registerRequestDrain } from "./request-drain";
import { registerOpenApi } from "./openapi";

export interface BuildAppOptions {
  auth: AuthService;
  database: DatabaseHealthClient;
  organizations: OrganizationsService;
  invitations: InvitationsService;
  memberships: MembershipsService;
  organizationRequests: OrganizationRequestsService;
  // Supplied by the application owner; isolated callers may omit either service.
  motionCatalog?: MotionCatalogService;
  motionPublication?: MotionPublicationService;
  documentationEnabled?: boolean;
  logger?: FastifyServerOptions["logger"];
}

function sendError(
  requestId: string,
  statusCode: number,
  detail: string,
  reply: FastifyReply,
): FastifyReply {
  return reply
    .header("x-request-id", requestId)
    .code(statusCode)
    .send({ detail });
}

function isInvalidJsonBody(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }

  return (
    error.code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
    error.code === "FST_ERR_CTP_INVALID_JSON_BODY"
  );
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    // Retain admitted HTTP work before the application releases the pool.
    forceCloseConnections: false,
    genReqId: createRequestId,
    logger: safeRequestLogger(options.logger),
  });

  registerRequestDrain(app);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest("authentication", null);
  registerRequestIdHeader(app);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApplicationError) {
      if (error.statusCode >= 500) {
        request.log.error(
          {
            ...getSafeErrorMetadata(error.cause ?? error),
            requestId: request.id,
          },
          error.message,
        );
      }

      return sendError(request.id, error.statusCode, error.message, reply);
    }

    if (hasZodFastifySchemaValidationErrors(error) || isInvalidJsonBody(error)) {
      return sendError(
        request.id,
        400,
        "The request contains invalid input.",
        reply,
      );
    }

    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;

    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      return sendError(
        request.id,
        statusCode,
        "The request could not be processed.",
        reply,
      );
    }

    request.log.error(
      { ...getSafeErrorMetadata(error), requestId: request.id },
      "Request failed",
    );

    return sendError(
      request.id,
      500,
      "An unexpected error occurred.",
      reply,
    );
  });

  if (options.documentationEnabled ?? false) {
    registerOpenApi(app);
  }

  app.register(healthRoutes, { database: options.database });
  app.register(authRoutes, { auth: options.auth });
  app.register(organizationsRoutes, {
    auth: options.auth,
    organizations: options.organizations,
  });
  app.register(invitationsRoutes, {
    auth: options.auth,
    invitations: options.invitations,
  });
  app.register(membershipsRoutes, {
    auth: options.auth,
    memberships: options.memberships,
  });
  app.register(organizationRequestsRoutes, {
    auth: options.auth,
    organizationRequests: options.organizationRequests,
  });

  if (options.motionCatalog) {
    app.register(motionCatalogRoutes, { auth: options.auth, motions: options.motionCatalog });
  }
  if (options.motionPublication) {
    app.register(motionPublicationRoutes, { auth: options.auth, publication: options.motionPublication });
  }

  app.setNotFoundHandler(async () => {
    throw new ApplicationError({
      detail: "The requested route does not exist.",
      statusCode: 404,
    });
  });

  return app;
}
