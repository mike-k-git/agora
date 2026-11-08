import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";
import { ApplicationError } from "../../errors/application-error";
import { createAuthenticate, setInvalidTokenChallenge } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import { InactiveUserError } from "../auth/user-lifecycle";
import type { PublicationNotices } from "./publication-notices";
import { publicationNoticeSchema, NOTICE_PAGE_SIZE } from "./schema";

const error = z.strictObject({ detail: z.string() });
/** Explicit acceptance-test composition only; app/index do not import this plugin. */
export const publicationNoticeRoutes: FastifyPluginAsyncZod<{ auth: AuthService; notices: PublicationNotices }> =
async (app, { auth, notices }) => {
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("Cache-Control", "private, no-store").header("Vary", "Authorization");
  });
  const authenticate = createAuthenticate(auth);
  const common = { tags: ["Notifications"], security: [{ CoreAccessToken: [] }] };
  async function active<T>(reply: { header(name: string, value: string): unknown }, run: () => Promise<T>): Promise<T> {
    try { return await run(); }
    catch (error) {
      if (error instanceof InactiveUserError) setInvalidTokenChallenge(reply);
      throw error;
    }
  }
  app.get("/notifications", {
    exposeHeadRoute: false, preHandler: authenticate,
    schema: { ...common, operationId: "listPublicationNoticesCandidate",
      querystring: z.strictObject({ cursor: z.string().min(1).max(512).optional() }),
      response: { 200: z.strictObject({ items: z.array(publicationNoticeSchema).max(NOTICE_PAGE_SIZE), nextCursor: z.string().nullable() }),
        400: error, 401: error, 503: error } },
    preValidation: async (request) => {
      if (request.body !== undefined || request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) > 0) {
        throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
      }
    },
  }, async (request, reply) => active(reply, () => notices.list(request.authentication!.userId, request.query.cursor)));
  app.post("/notifications/read", {
    preHandler: authenticate,
    schema: { ...common, operationId: "markPublicationNoticeReadCandidate", querystring: z.strictObject({}),
      body: z.strictObject({ notificationId: z.uuid().transform((value) => value.toLowerCase()) }),
      response: { 204: z.null(), 400: error, 401: error, 404: error, 503: error } },
  }, async (request, reply) => {
    await active(reply, () => notices.markRead(request.authentication!.userId, request.body.notificationId));
    return reply.code(204).send(null);
  });
};
