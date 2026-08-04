import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import type { DatabaseHealthClient } from "../database/prisma";
import { ApplicationError } from "../errors/application-error";

const serviceName = "agora-core-backend" as const;

const healthResponseSchema = z
  .object({
    status: z.literal("ok"),
    service: z.literal(serviceName),
    timestamp: z.string().datetime(),
  })
  .strict();

const readinessResponseSchema = z
  .object({
    status: z.literal("ready"),
    service: z.literal(serviceName),
    timestamp: z.string().datetime(),
    database: z.literal("connected"),
  })
  .strict();

const detailErrorSchema = z
  .object({
    detail: z.string(),
  })
  .strict();

interface HealthRouteOptions {
  database: DatabaseHealthClient;
}

export const healthRoutes: FastifyPluginAsyncZod<HealthRouteOptions> = async (
  app,
  { database },
) => {
  app.get(
    "/health",
    {
      schema: {
        operationId: "getCoreHealth",
        summary: "Check Core API liveness",
        description:
          "Confirms that the Core API process is running without accessing PostgreSQL.",
        tags: ["Health"],
        response: { 200: healthResponseSchema },
      },
    },
    async () => ({
      status: "ok" as const,
      service: serviceName,
      timestamp: new Date().toISOString(),
    }),
  );

  app.get(
    "/ready",
    {
      schema: {
        operationId: "getCoreReadiness",
        summary: "Check Core API readiness",
        description:
          "Confirms that the Core API can connect to its PostgreSQL database.",
        tags: ["Health"],
        response: {
          200: readinessResponseSchema,
          503: detailErrorSchema,
        },
      },
    },
    async () => {
      try {
        await database.ping();
      } catch (error) {
        throw new ApplicationError({
          detail: "The database is unavailable.",
          statusCode: 503,
          cause: error,
        });
      }

      return {
        status: "ready" as const,
        service: serviceName,
        timestamp: new Date().toISOString(),
        database: "connected" as const,
      };
    },
  );
};
