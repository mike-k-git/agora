import "server-only";

import { NextResponse } from "next/server";
import type { ZodType } from "zod";

import { getSession, touchSession } from "@/lib/auth/session";
import {
  toScopedViewer,
  toViewer,
  type ScopedViewer,
  type Viewer,
} from "@/lib/auth/viewer";
import { translatedForRequest } from "@/lib/i18n/server";
import type { AuthIdentity } from "@/lib/api/types";
import { ApiError } from "@/lib/mock/store";

async function toErrorResponse(error: unknown): Promise<NextResponse> {
  if (error instanceof ApiError) {
    // A 4xx is the caller's problem and the response already says so. A 5xx is
    // this deployment's problem — an unreachable backend, a missing endpoint, a
    // configuration nobody set — and whoever runs the stack has to see it in
    // the log rather than hear about it from the one person whose request
    // happened to hit it.
    if (error.status >= 500) {
      console.error(`[api] ${error.status} — ${error.message}`);
    }
    return NextResponse.json(
      { detail: await translatedForRequest(error.message) },
      { status: error.status },
    );
  }

  // Anything that is not an ApiError escaped without being described, so its
  // text is not fit to show: it can carry a query, a path or a stack. The
  // console gets the whole thing, the response gets a sentence.
  console.error("[api] unhandled route handler error:", error);
  return NextResponse.json(
    {
      detail: await translatedForRequest(
        "Something went wrong on our side. Nothing you did caused it — try again in a moment.",
      ),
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
    return NextResponse.json(
      { detail: await translatedForRequest("Not authenticated.") },
      { status: 401 },
    );
  }

  // An authenticated API call is the app's definition of "still working", and
  // this is where the idle window is pushed forward. It costs nothing until the
  // session is past halfway, and it is why someone mid-task is never signed out
  // from under themselves.
  await touchSession();

  try {
    return NextResponse.json(await fn(toViewer(identity)));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * The counterpart of `withSession` for everything the "all buildings" switch
 * can be pointed at — which, in practice, is most of the app: the dashboard,
 * notifications, motions, proposals, bylaws and the resident directory all have
 * a list the viewer expects to span their buildings.
 *
 * `withSession` is the narrower of the two and is kept for the handful of
 * endpoints that are meaningless without one building — chat, settings, the
 * session itself. It refuses the aggregate scope outright.
 *
 * **A `ScopedViewer` is not a licence to read everything.** Its `role` is the
 * panel's coarse role: in the aggregate scope `roleOf` sees no membership and
 * answers "admin" for the admin panel. Rights are held per building, so a
 * handler that needs a capability must resolve it against each membership —
 * `roleOf(viewer.panel, membership)` — the way `src/app/api/units/route.ts`
 * does. Checking `viewer.role` once would wave through buildings where the
 * account administers nothing.
 */
export async function withScope<T>(
  fn: (viewer: ScopedViewer) => T | Promise<T>,
): Promise<NextResponse> {
  const identity = await getSession();
  if (!identity) {
    return NextResponse.json(
      { detail: await translatedForRequest("Not authenticated.") },
      { status: 401 },
    );
  }

  await touchSession();

  try {
    return NextResponse.json(await fn(toScopedViewer(identity)));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * For an answer that is a file to save rather than data for a screen. It needs a
 * session and no building: an account that belongs to nowhere yet still has data
 * of its own. The file and every refusal are marked private and never stored.
 */
export async function withSessionFile(
  fileName: string,
  fn: (identity: AuthIdentity) => Promise<string>,
): Promise<Response> {
  const identity = await getSession();
  if (!identity) {
    return noStore(
      NextResponse.json(
        { detail: await translatedForRequest("Not authenticated.") },
        { status: 401 },
      ),
    );
  }

  await touchSession();

  try {
    return new Response(await fn(identity), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    const refused = await toErrorResponse(error);
    refused.headers.set("Cache-Control", "private, no-store");
    return refused;
  }
}

/** Marks an answer that holds one person's data as never to be stored. */
export function noStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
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
