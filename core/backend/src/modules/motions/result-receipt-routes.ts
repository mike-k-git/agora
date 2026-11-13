import type { FastifyPluginAsyncZod } from "@fastify/type-provider-zod";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { ApplicationError } from "../../errors/application-error";
import { createAuthenticate, setInvalidTokenChallenge } from "../auth/authenticate";
import type { AuthService } from "../auth/service";
import { InactiveUserError } from "../auth/user-lifecycle";
import { receiptEnvelopeSchema } from "./receipt-evidence";
import { receiptUnitsSchema, resultSchema, type createResultReceiptService } from "./result-receipt-service";

const id = z.uuid().transform((value) => value.toLowerCase());
const detail = z.strictObject({ detail: z.string() });
const errors = {
  access_refused: 403, result_pending: 409, no_result: 409, no_receipt: 404,
  result_unavailable: 503, receipt_unavailable: 503,
} as const;
const refused = (code: "access_refused" | "no_receipt") =>
  z.strictObject({ outcome: z.literal("refused"), errorCode: z.literal(code) });
const operator = (code: "result_unavailable" | "receipt_unavailable") =>
  z.strictObject({ outcome: z.literal("operator"), errorCode: z.literal(code) });

const common = {
  tags: ["Motions"], security: [{ CoreAccessToken: [] }], querystring: z.strictObject({}),
};
const failures = {
  400: detail, 401: detail, 403: refused("access_refused"),
  409: z.strictObject({ outcome: z.literal("refused"), errorCode: z.enum(["result_pending", "no_result"]) }),
};

async function respond<T>(
  reply: FastifyReply,
  read: () => Promise<{ value: T } | { error: keyof typeof errors }>,
  unavailable: "result_unavailable" | "receipt_unavailable",
) {
  try {
    const result = await read();
    if ("value" in result) return reply.code(200).send(result.value);
    const status = errors[result.error];
    return reply.code(status).send({ outcome: status === 503 ? "operator" : "refused", errorCode: result.error });
  } catch (error) {
    if (error instanceof InactiveUserError) {
      setInvalidTokenChallenge(reply);
      return reply.code(401).send({ detail: "Not authenticated." });
    }
    return reply.code(503).send({ outcome: "operator", errorCode: unavailable });
  }
}

/** Registered by the opt-in voting application; absent when voting is disabled. */
export const motionResultReceiptRoutes: FastifyPluginAsyncZod<{
  auth: AuthService;
  reads: ReturnType<typeof createResultReceiptService>;
}> = async (app, { auth, reads }) => {
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "private, no-store").header("vary", "Authorization");
  });
  app.addHook("preValidation", async (request) => {
    if (request.body !== undefined || request.headers["transfer-encoding"]
      || Number(request.headers["content-length"] ?? 0) > 0) {
      throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
    }
  });
  const authenticate = createAuthenticate(auth);
  app.get("/motions/:motionId/result", {
    exposeHeadRoute: false,
    preHandler: authenticate,
    schema: { ...common, operationId: "readCoreMotionResultCandidate",
      params: z.strictObject({ motionId: id }), response: { ...failures, 200: resultSchema, 503: operator("result_unavailable") } },
  }, async (request, reply) => respond(reply, () => reads.result({
    ...request.params, userId: request.authentication!.userId,
  }), "result_unavailable"));
  app.get("/motions/:motionId/receipt-units", {
    exposeHeadRoute: false,
    preHandler: authenticate,
    schema: { ...common, operationId: "discoverCoreMotionReceiptUnitsCandidate",
      params: z.strictObject({ motionId: id }),
      response: { ...failures, 200: receiptUnitsSchema, 503: operator("result_unavailable") } },
  }, async (request, reply) => respond(reply, () => reads.receiptUnits({
    ...request.params, userId: request.authentication!.userId,
  }), "result_unavailable"));
  app.get("/motions/:motionId/receipt/:unitId", {
    exposeHeadRoute: false,
    preHandler: authenticate,
    schema: { ...common, operationId: "downloadCoreMotionReceiptCandidate",
      params: z.strictObject({ motionId: id, unitId: id }),
      response: { ...failures, 200: receiptEnvelopeSchema, 404: refused("no_receipt"), 503: operator("receipt_unavailable") } },
  }, async (request, reply) => respond(reply, () => reads.receipt({
    ...request.params, userId: request.authentication!.userId,
  }), "receipt_unavailable"));
};
