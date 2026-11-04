import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";
import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import { motionMetadataSchema, serializeMotionMetadata } from "./catalog-metadata";
import type { MotionPublicationService } from "./publication-service";

// Accepted #169 publication boundary, registered through the app-owned service.
// Publication stores notices; it starts no roster/OPEN/SEAL worker.
export const motionPublicationRoutes: FastifyPluginAsyncZod<{ auth: AuthService; publication: MotionPublicationService }> = async (app, { auth, publication }) => {
  const detail = z.object({ detail: z.string() }).strict();
  app.addHook("onRequest", async (_request, reply) => { reply.header("cache-control", "no-store"); });
  app.post("/motions/:motionId/publish", {
    preHandler: createAuthenticate(auth),
    schema: {
      operationId: "publishCoreMotionDraft", summary: "Publish an ordinary draft atomically with its notices",
      tags: ["Motions"], security: [{ CoreAccessToken: [] }],
      params: z.object({ motionId: z.uuid().transform((id) => id.toLowerCase()) }).strict(),
      body: z.object({}).strict(),
      response: { 200: motionMetadataSchema, 400: detail, 401: detail, 404: detail, 409: detail, 503: detail },
    },
  }, async (request) => {
    if (request.authentication === null) throw new Error("Authentication pre-handler did not set request identity");
    return serializeMotionMetadata(await publication.publish(request.authentication.userId, request.params.motionId));
  });
};
