import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
} from "@fastify/type-provider-zod";
import type { FastifyInstance } from "fastify";

export const DOCUMENTATION_PATH = "/documentation";

export function registerOpenApi(app: FastifyInstance): void {
  app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Agora Core API",
        description:
          "REST API for Agora identity and residential community management.",
        version: "1.0.0",
      },
      servers: [
        {
          url: "/api/core",
          description: "Core API through Nginx",
        },
      ],
      components: {
        securitySchemes: {
          CoreAccessToken: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "JWT",
            description: "Core HS256 access token.",
          },
        },
      },
      tags: [
        {
          name: "Authentication",
          description:
            "Core password authentication, refresh sessions, logout, and current user.",
        },
        {
          name: "Health",
          description: "Core API liveness and readiness checks.",
        },
        {
          name: "Organizations",
          description:
            "Organizations, the building directory, and unit administration.",
        },
        {
          name: "Invitations",
          description:
            "Inviting residents, claiming invitations, and membership administration.",
        },
        {
          name: "Memberships",
          description:
            "Administrative assignment of owners and tenants to units.",
        },
      ],
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });

  app.register(fastifySwaggerUi, {
    routePrefix: DOCUMENTATION_PATH,
    indexPrefix: "/api/core",
    uiConfig: {
      deepLinking: true,
      docExpansion: "list",
    },
  });
}
