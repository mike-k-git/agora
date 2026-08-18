import { Prisma } from "../generated/prisma/client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function getPostgresErrorCode(error: unknown): string | undefined {
  let cause: unknown;

  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    isRecord(error.meta)
  ) {
    const driverError = error.meta.driverAdapterError;
    cause = isRecord(driverError) ? driverError.cause : undefined;
  } else if (isRecord(error)) {
    cause = error.cause;
  }

  const originalCode = isRecord(cause) ? cause.originalCode : undefined;

  if (
    typeof originalCode === "string" &&
    /^[0-9A-Z]{5}$/u.test(originalCode)
  ) {
    return originalCode;
  }

  if (
    isRecord(error) &&
    typeof error.code === "string" &&
    /^[0-9A-Z]{5}$/u.test(error.code)
  ) {
    return error.code;
  }

  return undefined;
}
