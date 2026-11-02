import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import { z } from "zod";

import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import { motionMetadataSchema, motionRatioSchema, serializeMotionMetadata } from "./catalog-metadata";
import type { MotionCatalogService } from "./catalog-service";
import { hasMinimumUtcVotingWindow } from "./voting-window";
import { motionDraftTitle, motionDraftDescription } from "./draft-text";

const id = z.uuid().transform((value) => value.toLowerCase());
const detailError = z.object({ detail: z.string() }).strict();
const body = z.object({
  organizationId: id,
  title: motionDraftTitle,
  description: motionDraftDescription,
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
  quorumThreshold: motionRatioSchema,
  passingThreshold: motionRatioSchema.refine((value) => value !== "0.0000"),
  opensAt: z.iso.datetime(), closesAt: z.iso.datetime(),
}).strict().refine((value) => hasMinimumUtcVotingWindow(value.opensAt, value.closesAt));
const patchBody = z.object({
  title: motionDraftTitle.optional(), description: motionDraftDescription.optional(),
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]).optional(),
  quorumThreshold: motionRatioSchema.optional(), passingThreshold: motionRatioSchema.refine((value) => value !== "0.0000").optional(),
  opensAt: z.iso.datetime().optional(), closesAt: z.iso.datetime().optional(),
}).strict().refine((value) => Object.keys(value).length > 0);

interface MotionCatalogRouteOptions { auth: AuthService; motions: MotionCatalogService }

// Candidate #157 interface, composed only by explicit acceptance-test callers.
// Neither buildApp nor index.ts registers it until owner review accepts the DTOs.
export const motionCatalogRoutes: FastifyPluginAsyncZod<MotionCatalogRouteOptions> = async (app, { auth, motions }) => {
  const authenticate = createAuthenticate(auth);
  app.addHook("onRequest", async (_request, reply) => { reply.header("cache-control", "no-store"); });

  app.post("/motions", {
    preHandler: authenticate,
    schema: {
      operationId: "createCoreMotionDraft", summary: "Create an ordinary motion draft",
      description: "Creates DRAFT only for an active organization administrator, with at least 30 scheduled voting minutes; no publication, snapshot or VMS dispatch.",
      tags: ["Motions"], security: [{ CoreAccessToken: [] }], body,
      response: { 201: motionMetadataSchema, 400: detailError, 401: detailError, 404: detailError, 503: detailError },
    },
  }, async (request, reply) => {
    if (request.authentication === null) throw new Error("Authentication pre-handler did not set request identity");
    const { opensAt, closesAt, ...fields } = request.body;
    const created = await motions.createDraft(request.authentication.userId, {
      ...fields, opensAt: new Date(opensAt), closesAt: new Date(closesAt),
    });
    return reply.code(201).send(serializeMotionMetadata(created));
  });

  app.patch("/motions/:motionId", {
    preHandler: authenticate,
    schema: {
      operationId: "updateCoreMotionDraft", summary: "Partially edit an ordinary DRAFT; overlapping fields are last-write-wins",
      tags: ["Motions"], security: [{ CoreAccessToken: [] }],
      params: z.object({ motionId: id }).strict(), body: patchBody,
      response: { 200: motionMetadataSchema, 400: detailError, 401: detailError, 404: detailError, 409: detailError, 503: detailError },
    },
  }, async (request) => {
    if (request.authentication === null) throw new Error("Authentication pre-handler did not set request identity");
    return serializeMotionMetadata(await motions.updateDraft(request.authentication.userId, request.params.motionId, request.body));
  });

  app.get("/motions", {
    preHandler: authenticate,
    schema: {
      operationId: "listCoreMotionMetadata", summary: "List organization-scoped motion metadata",
      description: "Lists one explicitly selected organization; preparation rows remain administrator-only. Reads do not dispatch or transition motions.",
      tags: ["Motions"], security: [{ CoreAccessToken: [] }],
      querystring: z.object({
        organizationId: id, scope: z.enum(["drafts", "active", "past"]).default("active"),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        cursor: z.string().min(1).max(1024).optional(),
      }).strict(),
      response: { 200: z.object({ items: z.array(motionMetadataSchema), nextCursor: z.string().nullable() }).strict(), 400: detailError, 401: detailError, 404: detailError },
    },
  }, async (request) => {
    if (request.authentication === null) throw new Error("Authentication pre-handler did not set request identity");
    const { organizationId, scope, limit, cursor } = request.query;
    const page = await motions.list(request.authentication.userId, organizationId, scope, limit, cursor);
    return { items: page.items.map(serializeMotionMetadata), nextCursor: page.nextCursor };
  });

  app.get("/motions/:motionId", {
    preHandler: authenticate,
    schema: {
      operationId: "getCoreMotionMetadata", summary: "Read authorized motion metadata",
      tags: ["Motions"], security: [{ CoreAccessToken: [] }],
      params: z.object({ motionId: id }).strict(),
      response: { 200: motionMetadataSchema, 400: detailError, 401: detailError, 404: detailError },
    },
  }, async (request) => {
    if (request.authentication === null) throw new Error("Authentication pre-handler did not set request identity");
    return serializeMotionMetadata(await motions.get(request.authentication.userId, request.params.motionId));
  });
};
