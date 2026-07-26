import "server-only";

import { NextResponse } from "next/server";
import type { ZodType } from "zod";

import type { AuthIdentity } from "@/lib/api/types";
import { getSession } from "@/lib/auth/session";
import { ApiError } from "@/lib/mock/store";

/**
 * Wraps a Route Handler body: resolves the session, converts `ApiError` into
 * the `{ detail }` error envelope the client expects, and never lets an
 * unexpected throw escape as an HTML error page.
 */
export async function withSession<T>(
  fn: (viewer: AuthIdentity) => T | Promise<T>,
): Promise<NextResponse> {
  const viewer = await getSession();
  if (!viewer) {
    return NextResponse.json({ detail: "Not authenticated." }, { status: 401 });
  }

  try {
    return NextResponse.json(await fn(viewer));
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    console.error("Unhandled route handler error:", error);
    return NextResponse.json({ detail: "Unexpected server error." }, { status: 500 });
  }
}

/** Parses and validates a JSON request body, throwing `ApiError` on failure. */
export async function parseBody<T>(request: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError(400, "Request body must be valid JSON.");
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new ApiError(
      422,
      first ? `${first.path.join(".") || "body"}: ${first.message}` : "Invalid request body.",
    );
  }
  return result.data;
}
