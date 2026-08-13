import "server-only";

import { getUpstreamCredential } from "@/lib/auth/session";
import { ApiError } from "@/lib/mock/store";

/**
 * The seam between this app and the Core backend.
 *
 * The browser only ever talks to this origin. A Route Handler under
 * `src/app/api/**` forwards here, so there is no CORS, no cross-site cookie and
 * no call site that has to know where the backend lives.
 *
 * Every failure below is logged before it is thrown. A request that fails only
 * in someone's browser is a bug report nobody can act on; the point of these
 * lines is that the person running the stack sees which URL was called and what
 * came back, without asking the person who hit it.
 */

function upstreamBase(): string | null {
  const raw = process.env.AGORA_API_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

/**
 * One log line per upstream failure.
 *
 * Deliberately narrow: the method, the URL and what came back. Never the
 * `Authorization` header, the access token or a request body — this stream ends
 * up in container logs, and a credential written there outlives every session
 * it was issued for.
 */
function logUpstreamFailure(method: string, url: string, outcome: string): void {
  console.error(`[upstream] ${method} ${url} — ${outcome}`);
}

/**
 * FastAPI returns `{"detail": "..."}` for raised errors but
 * `{"detail": [{loc, msg, type}, ...]}` for request-validation failures.
 * Both are flattened to one human-readable string so the client only ever
 * deals with `{ detail: string }`.
 */
function readDetail(body: unknown, status: number): string {
  if (typeof body === "object" && body !== null && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;

    if (typeof detail === "string") return detail;

    if (Array.isArray(detail)) {
      const first = detail[0];
      if (typeof first === "object" && first !== null) {
        const { loc, msg } = first as { loc?: unknown; msg?: unknown };
        const field = Array.isArray(loc) ? loc.filter((p) => p !== "body").join(".") : "";
        const message = typeof msg === "string" ? msg : "is invalid";
        return field ? `${field}: ${message}` : message;
      }
    }
  }
  return `Request failed with status ${status}.`;
}

/**
 * The one place the backend credential is attached.
 *
 * The token is issued by the backend at login and kept in this app's own
 * httpOnly cookie (see `src/lib/auth/session.ts`), so every proxied route
 * picks it up by calling this and nothing else has to know it exists.
 *
 * Returns nothing when the provider is still the in-memory store, or when the
 * token has outlived its fifteen minutes. In the second case the request goes
 * out unauthenticated and comes back `401`, which `proxyJson` turns into a
 * message about the session rather than a bare status line.
 *
 * Nothing renews it *yet*. The backend does ship `POST /auth/refresh`, but this
 * app neither stores the refresh credential nor rotates it, so an eight-hour
 * session outlives its fifteen-minute token by most of its length — see
 * `docs/BACKEND-CONTRACT.md` §1.2 for what wiring it up requires.
 */
export async function upstreamAuth(
  _viewer: { userId: string },
): Promise<{ accessToken?: string }> {
  const credential = await getUpstreamCredential();
  return credential ? { accessToken: credential.accessToken } : {};
}

/**
 * True for a `404` that means "this app called a route the backend does not
 * serve", as opposed to one that means "no such record".
 *
 * The two are worth telling apart because the frontend deliberately returns
 * `404` for a record in another building (`docs/BACKEND-CONTRACT.md` §3.3), so
 * a blanket "404 means unimplemented" would report a working access rule as a
 * missing endpoint. The discriminator is the error envelope: every endpoint
 * this app talks to answers `{detail}` (§3.1), while a framework's own
 * route-not-found reply does not.
 */
function isRouteMissing(status: number, body: unknown): boolean {
  if (status !== 404) return false;
  return !(typeof body === "object" && body !== null && "detail" in body);
}

/**
 * Forwards a request to the backend and returns its JSON body.
 *
 * The viewer's identity travels as a bearer token, never as a body field, so
 * an endpoint cannot be tricked into acting as someone else. Errors come back
 * as `ApiError`, which `withSession` already converts into the `{ detail }`
 * envelope, so a proxied route and a store-backed route fail identically.
 *
 * Nothing here assumes what the backend has or has not built. Every call is
 * attempted, and each failure reports what actually happened: unreachable,
 * route absent, or an error the backend itself described.
 */
export async function proxyJson<T>(
  path: string,
  init: RequestInit & { accessToken?: string } = {},
): Promise<T> {
  const { accessToken, headers, ...rest } = init;
  const method = rest.method ?? "GET";

  const base = upstreamBase();
  if (!base) {
    logUpstreamFailure(method, path, "AGORA_API_URL is not set");
    throw new ApiError(
      500,
      "This deployment has no backend address. Set AGORA_API_URL, " +
        "or set USE_MOCK_DATA=true to answer from the demo store.",
    );
  }

  const url = `${base}${path}`;

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...headers,
      },
      // Server-to-server call inside the deployment; nothing here is cacheable
      // because every response is scoped to one viewer and one building.
      cache: "no-store",
    });
  } catch (cause) {
    // The cause carries the only detail that distinguishes a refused
    // connection from an unresolved hostname from a timeout, and it is
    // discarded by the throw below — so it is logged before that happens.
    logUpstreamFailure(
      method,
      url,
      `no response: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    throw new ApiError(502, "The backend did not respond.");
  }

  if (response.status === 204) return undefined as T;

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON response — readDetail falls back to the status line.
  }

  if (response.status === 401 && accessToken) {
    // Only when this app actually presented a token: then a 401 is not the
    // caller's mistake but a credential that expired or was rejected, and
    // "sign in again" is the honest instruction.
    //
    // The `accessToken` guard matters because the login and register calls in
    // `src/lib/auth/core-client.ts` go through here carrying no credential —
    // for them a 401 means the password was wrong, and rewriting that into
    // "your session has expired" would tell someone who never had a session
    // that theirs ran out.
    logUpstreamFailure(method, url, "401 — the access token was rejected");
    throw new ApiError(401, "Your session has expired. Sign in again.");
  }

  if (isRouteMissing(response.status, body)) {
    logUpstreamFailure(method, url, "404 — the backend serves no such route");
    throw new ApiError(
      501,
      `${method} ${path} is not implemented on the backend yet. ` +
        "Set USE_MOCK_DATA=true to answer it from the demo store.",
    );
  }

  if (!response.ok) {
    const detail = readDetail(body, response.status);
    logUpstreamFailure(method, url, `${response.status} — ${detail}`);
    throw new ApiError(response.status, detail);
  }

  return body as T;
}
