import type { FastifyRequest, FastifyServerOptions } from "fastify";

const requestMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT"]);

/** Only registered route patterns, never raw URLs, params, headers or bodies. */
function serializeRequest(request: FastifyRequest) {
  return {
    method: requestMethods.has(request.method) ? request.method : "OTHER",
    route: request.routeOptions?.url ?? "<unmatched>",
  };
}

export function safeRequestLogger(logger: FastifyServerOptions["logger"]): FastifyServerOptions["logger"] {
  if (logger === false) return false;
  const options = typeof logger === "object" ? logger : {};
  return {
    ...options,
    serializers: { ...options.serializers, req: serializeRequest },
  };
}

// Exact diagnostic vocabulary, not a regex/length check that would permit
// identifier-shaped secrets. Unknown values are discarded, never echoed.
const errorTypes = new Set([
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError",
  "EvalError", "AggregateError", "ApplicationError", "UserLifecycleTimeoutError",
  "PrismaClientKnownRequestError", "PrismaClientUnknownRequestError",
  "PrismaClientInitializationError", "PrismaClientValidationError",
  "PrismaClientRustPanicError", "ResponseSerializationError",
]);
const errorCodes = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EPIPE",
  "08006", "23503", "23505", "23514", "40001", "40P01", "55P03", "57014",
  "P1001", "P1002", "P1017", "P2002", "P2003", "P2024", "P2028",
  "FST_ERR_REP_INVALID_PAYLOAD_TYPE", "FST_ERR_RESPONSE_SERIALIZATION",
]);

export function getSafeErrorMetadata(error: unknown): { errorType: string; errorCode?: string } {
  const name = error instanceof Error ? Object.getOwnPropertyDescriptor(error, "name")?.value as unknown : undefined;
  const nativeType = error instanceof TypeError ? "TypeError"
    : error instanceof RangeError ? "RangeError"
    : error instanceof ReferenceError ? "ReferenceError"
    : error instanceof SyntaxError ? "SyntaxError"
    : error instanceof URIError ? "URIError"
    : error instanceof EvalError ? "EvalError"
    : error instanceof AggregateError ? "AggregateError" : "Error";
  const errorType = error instanceof Error
    ? (typeof name === "string" && errorTypes.has(name) ? name : nativeType)
    : typeof error;
  // Do not invoke a provider-supplied code getter or coerce an arbitrary object.
  const code = typeof error === "object" && error !== null
    ? Object.getOwnPropertyDescriptor(error, "code")?.value as unknown
    : undefined;
  return typeof code === "string" && errorCodes.has(code)
    ? { errorType, errorCode: code }
    : { errorType };
}
