import "server-only";

import { NextResponse } from "next/server";
import type { ZodType } from "zod";

import { getSession } from "@/lib/auth/session";
import {
  toScopedViewer,
  toViewer,
  type ScopedViewer,
  type Viewer,
} from "@/lib/auth/viewer";
import { ApiError } from "@/lib/mock/store";

function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    // A 4xx is the caller's problem and the response already says so. A 5xx is
    // this deployment's problem — an unreachable backend, a missing endpoint, a
    // configuration nobody set — and whoever runs the stack has to see it in
    // the log rather than hear about it from the one person whose request
    // happened to hit it.
    if (error.status >= 500) {
      console.error(`[api] ${error.status} — ${error.message}`);
    }
    return NextResponse.json({ detail: error.message }, { status: error.status });
  }

  // Anything that is not an ApiError escaped without being described, so its
  // text is not fit to show: it can carry a query, a path or a stack. The
  // console gets the whole thing, the response gets a sentence.
  console.error("[api] unhandled route handler error:", error);
  return NextResponse.json(
    {
      detail:
        "Something went wrong on our side. Nothing you did caused it — try again in a moment.",
    },
    { status: 500 },
  );
}

/**
 * Wraps a Route Handler body: resolves the session, flattens it to the active
 * building's `Viewer`, converts `ApiError` into the `{ detail }` error
 * envelope the client expects, and never lets an unexpected throw escape as an
 * HTML error page.
 *
 * Resolving the viewer here is what makes per-building rights uniform: every
 * endpoint sees exactly one building's membership and cannot accidentally act
 * with rights held somewhere else.
 */
export async function withSession<T>(
  fn: (viewer: Viewer) => T | Promise<T>,
): Promise<NextResponse> {
  const identity = await getSession();
  if (!identity) {
    return NextResponse.json({ detail: "Not authenticated." }, { status: 401 });
  }

  try {
    return NextResponse.json(await fn(toViewer(identity)));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * The aggregate counterpart of `withSession`, for the two endpoints that read
 * across buildings — the dashboard and notifications.
 *
 * Everything else keeps `withSession`, which refuses the aggregate scope. That
 * split is the whole guarantee: an endpoint cannot accidentally leak a second
 * building's data by forgetting to filter, because it never receives more than
 * one building to begin with.
 */
export async function withScope<T>(
  fn: (viewer: ScopedViewer) => T | Promise<T>,
): Promise<NextResponse> {
  const identity = await getSession();
  if (!identity) {
    return NextResponse.json({ detail: "Not authenticated." }, { status: 401 });
  }

  try {
    return NextResponse.json(await fn(toScopedViewer(identity)));
  } catch (error) {
    return toErrorResponse(error);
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
