import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import type { FastifyReply } from "fastify";
import { z } from "zod";

import { ApplicationError } from "../../errors/application-error";
import { createAuthenticate } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import type { BallotActionResult, createBallotActionService } from "./ballot-action";

const id = z.uuid().transform((value) => value.toLowerCase());
const hex = z.string().regex(/^[0-9a-f]{64}$/u);
const receipt = z.strictObject({ motion_id: z.uuid(), unit_id: z.uuid(), choice: z.enum(["yes", "no"]), salt: hex, leaf_hash: hex });
const errorBody = z.strictObject({
  outcome: z.enum(["refused", "rejected", "retry", "operator", "unknown"]),
  errorCode: z.enum(["access_refused", "motion_unavailable", "deadline_reached", "motion_not_open", "lock_unavailable", "ballot_unavailable", "ballot_outcome_unknown"]),
});
const detail = z.strictObject({ detail: z.string() });
const failures = { 400: detail, 401: detail, 403: errorBody, 409: errorBody, 500: detail, 502: errorBody, 503: errorBody };
type Target = { motionId: string; unitId: string; operation: "cast" | "withdraw"; choice?: "yes" | "no" };

function respond(reply: FastifyReply, target: Target, result: BallotActionResult) {
  if (result.kind === "success") {
    if (target.operation === "withdraw" && result.operation === "withdraw" && result.status === 204) return reply.code(204).send();
    if (target.operation === "cast" && result.operation === "cast" && (result.status === 200 || result.status === 201)) {
      // Explicitly project private receipt fields; never spread a service object.
      const r = result.receipt;
      const parsed = receipt.safeParse({ motion_id: r.motion_id, unit_id: r.unit_id, choice: r.choice, salt: r.salt, leaf_hash: r.leaf_hash });
      if (parsed.success && parsed.data.motion_id === target.motionId && parsed.data.unit_id === target.unitId && parsed.data.choice === target.choice) {
        return reply.code(result.status).send(parsed.data);
      }
    }
    return reply.code(502).send({ outcome: "unknown", errorCode: "ballot_outcome_unknown" });
  }
  if (result.kind === "refused" && result.errorCode === "access_refused") return reply.code(403).send({ outcome: "refused", errorCode: "access_refused" });
  if (result.kind === "refused" && (result.errorCode === "motion_unavailable" || result.errorCode === "deadline_reached")) {
    return reply.code(409).send({ outcome: "refused", errorCode: result.errorCode });
  }
  if (result.kind === "rejected" && result.errorCode === "motion_not_open") return reply.code(409).send({ outcome: "rejected", errorCode: "motion_not_open" });
  if (result.kind === "retry" && result.errorCode === "lock_unavailable") return reply.code(503).send({ outcome: "retry", errorCode: "lock_unavailable" });
  if (result.kind === "unknown") return reply.code(502).send({ outcome: "unknown", errorCode: "ballot_outcome_unknown" });
  return reply.code(503).send({ outcome: "operator", errorCode: "ballot_unavailable" });
}

/** Candidate Core HTTP boundary only; DTO/error mappings await frontend review.
 * No runtime importer/registration. Trusted composition must supply the real
 * DB authorizer + signer + single-send client, never a browser-supplied actor.
 */
export const motionBallotRoutes: FastifyPluginAsyncZod<{
  auth: AuthService; ballots: ReturnType<typeof createBallotActionService>;
}> = async (app, { auth, ballots }) => {
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", "Authorization");
  });
  const authenticate = createAuthenticate(auth);
  async function act(userId: string, target: Target, reply: FastifyReply) {
    try { return respond(reply, target, await ballots.act({ ...target, userId })); }
    catch {
      // An unexpected exception is not proof that a remote write did not occur.
      return reply.code(502).send({ outcome: "unknown", errorCode: "ballot_outcome_unknown" });
    }
  }
  app.post("/motions/:motionId/ballots", {
    preHandler: authenticate,
    schema: { operationId: "castCoreResidentBallotCandidate", tags: ["Motions"], security: [{ CoreAccessToken: [] }],
      params: z.strictObject({ motionId: id }), querystring: z.strictObject({}),
      body: z.strictObject({ unitId: id, choice: z.enum(["yes", "no"]) }), response: { 200: receipt, 201: receipt, ...failures } },
  }, async (request, reply) => {
    if (request.authentication === null) throw new Error("Missing authenticated identity");
    return act(request.authentication.userId, { motionId: request.params.motionId, ...request.body, operation: "cast" }, reply);
  });
  app.delete("/motions/:motionId/ballots/:unitId", {
    preHandler: authenticate,
    preValidation: async (request) => {
      if (request.body !== undefined) throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
    },
    schema: { operationId: "withdrawCoreResidentBallotCandidate", tags: ["Motions"], security: [{ CoreAccessToken: [] }],
      params: z.strictObject({ motionId: id, unitId: id }), querystring: z.strictObject({}), response: { 204: z.undefined(), ...failures } },
  }, async (request, reply) => {
    if (request.authentication === null) throw new Error("Missing authenticated identity");
    return act(request.authentication.userId, { ...request.params, operation: "withdraw" }, reply);
  });
};
