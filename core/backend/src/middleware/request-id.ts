import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";

import type { FastifyInstance } from "fastify";

export const REQUEST_ID_HEADER = "x-request-id";

const validRequestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

export function createRequestId(request: IncomingMessage): string {
  const incomingRequestId = request.headers[REQUEST_ID_HEADER];

  if (
    typeof incomingRequestId === "string" &&
    validRequestIdPattern.test(incomingRequestId)
  ) {
    return incomingRequestId;
  }

  return randomUUID();
}

export function registerRequestIdHeader(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply, payload) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    return payload;
  });
}
