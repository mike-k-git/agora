import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { getUpstreamCredential } from "@/lib/auth/session";
import { ApiError, ErasureRefusedError } from "@/lib/mock/store";

/**
 * Nothing answered. Still a 503 for a read, but a write has to be told apart
 * from Core's own 503: that one is a refusal, while here the write may have
 * reached Core and committed before the answer was lost.
 */
export class UpstreamUnreachableError extends ApiError {
  constructor(message: string) {
    super(503, message);
    this.name = "UpstreamUnreachableError";
  }
}

/**
 * The seam between this app and the Core backend.
 *
 * The browser only ever talks to this origin. A Route Handler under
 * `src/app/api/**` forwards here, so there is no CORS, no cross-site cookie and
 * no call site that has to know where the backend lives.
 *
 * Two audiences, and they are told different things. The person in front of the
 * screen gets a sentence about what happened to them and what to do next, with
 * no hostnames, no variable names and no stack traces. Whoever is building gets
 * the URL and the underlying cause, on the console, in development only.
 */

/**
 * Whether to include diagnostics meant for the person writing the code.
 *
 * `NODE_ENV` is inlined at build time, so in a production bundle every branch
 * guarded by this collapses and the detail cannot be printed by accident.
 */
const inDevelopment = process.env.NODE_ENV !== "production";

export function upstreamBase(): string | null {
  const raw = process.env.AGORA_API_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

/**
 * Digs the useful part out of what `fetch` throws.
 *
 * Node reports every network failure as `TypeError: fetch failed`, which says
 * nothing. The part worth reading — `ECONNREFUSED`, `ENOTFOUND`,
 * `UND_ERR_CONNECT_TIMEOUT` — is buried on `cause`, and when a hostname
 * resolves to several addresses it is buried one level deeper still, inside an
 * `AggregateError.errors`. Walking both is the difference between "something
 * went wrong" and "nothing is listening on that port".
 */
function describeCause(cause: unknown): string {
  const seen = new Set<unknown>();
  let current: unknown = cause;

  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current);

    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") {
      const message = current instanceof Error ? current.message : String(current);
      return `${code} (${message})`;
    }

    // An AggregateError holds one failure per address that was tried; the first
    // is representative, and listing all of them buries the answer.
    const errors = (current as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0) {
      current = errors[0];
      continue;
    }

    current = (current as { cause?: unknown }).cause;
  }

  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * One line per upstream failure.
 *
 * In production it is a summary: method, path, what went wrong. In development
 * it also carries the full URL and the underlying cause, which is what turns
 * "the backend did not respond" into "nothing is listening on that port".
 *
 * Never the `Authorization` header, the access token or a request body — this
 * stream ends up in container logs, and a credential written there outlives
 * every session it was issued for.
 */
function logUpstreamFailure(
  method: string,
  path: string,
  summary: string,
  diagnostics?: { url?: string; cause?: unknown },
  level: "error" | "warn" = "error",
): void {
  const log = level === "warn" ? console.warn : console.error;
  if (!inDevelopment) {
    log(`[upstream] ${method} ${path} — ${summary}`);
    return;
  }

  const where = diagnostics?.url ?? path;
  const why =
    diagnostics && "cause" in diagnostics ? `: ${describeCause(diagnostics.cause)}` : "";
  log(`[upstream] ${method} ${where} — ${summary}${why}`);
}

/**
 * The backend's own explanation, or null when it did not give one.
 *
 * Two shapes are accepted because the two services differ: Core answers
 * `{"detail": "..."}`, and FastAPI — which VMS uses — answers
 * `{"detail": [{loc, msg, type}, ...]}` for request-validation failures. Both
 * flatten to one sentence.
 *
 * Null matters: it is how the caller knows the reply came from a framework
 * rather than from an endpoint, and it must not be turned into a placeholder
 * sentence here.
 */
export function readDetail(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("detail" in body)) return null;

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
  return null;
}

/**
 * Appends a hint only a developer can act on, and only where one is reading.
 *
 * Exported because the same rule applies to every message that can reach a
 * screen: environment variable names, hostnames and internal endpoint paths are
 * useful while building and are noise — occasionally worse than noise — to the
 * person trying to sign in.
 */
export function withDeveloperHint(message: string, hint: string): string {
  return inDevelopment ? `${message} (${hint})` : message;
}

/**
 * The one place the backend credential is attached.
 *
 * The token is issued by the backend at login and kept in this app's own
 * httpOnly cookie (see `src/lib/auth/session.ts`), so every proxied route
 * picks it up by calling this and nothing else has to know it exists.
 *
 * The access token is renewed here when it is close to expiring:
 * `getUpstreamCredential` spends the refresh credential, re-issues the session
 * cookie and hands back the successor, so a Route Handler never has to know
 * that any of it happened.
 *
 * Returns nothing when the provider is still the in-memory store, or when the
 * session can no longer act upstream at all — the refresh family expired, or
 * Core refused it. In that case the request goes out unauthenticated, comes
 * back `401`, and `proxyJson` turns it into "sign in again".
 *
 * Inside `withRenderCredential` it returns the credential the render was given
 * and nothing else. A page render cannot write cookies, so a refresh there
 * would spend the credential and lose its successor (`docs/SSR.md`, rule 1).
 */
export async function upstreamAuth(
  _viewer: { userId: string },
): Promise<{ accessToken?: string }> {
  const rendering = renderCredential.getStore();
  if (rendering !== undefined) return rendering;

  const credential = await getUpstreamCredential();
  return credential ? { accessToken: credential.accessToken } : {};
}

/** The credential of the page render in progress, if any. */
const renderCredential = new AsyncLocalStorage<{ accessToken?: string }>();

/**
 * The credential of the page render in progress, or `undefined` outside one.
 * For the few callers that read the stored credential without `upstreamAuth`.
 */
export function currentRenderCredential(): { accessToken?: string } | undefined {
  return renderCredential.getStore();
}

/**
 * Runs `read` with a fixed credential: every `upstreamAuth` call inside it,
 * however deep, gets `auth` and never refreshes. For server rendering only
 * (`src/lib/api/render.ts`); a Route Handler refreshes as usual.
 */
export function withRenderCredential<T>(
  auth: { accessToken?: string },
  read: () => Promise<T>,
): Promise<T> {
  return renderCredential.run(auth, read);
}

/**
 * The Core routes this app calls **without** a credential, because they are how
 * one is obtained or discarded.
 *
 * Kept as a list rather than inferred from the absence of a token: after the
 * refresh family expires, a normal data call also goes out with no token, and
 * inferring would then misread its `401` as a wrong password.
 */
const UNAUTHENTICATED_ROUTES = [
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/logout",
];

function isUnauthenticatedRoute(path: string): boolean {
  return UNAUTHENTICATED_ROUTES.includes(path.split("?")[0]);
}

/**
 * What Core answers for a path it serves no route for.
 *
 * It installs its own `setNotFoundHandler` (`core/backend/src/app.ts`), so its
 * route-not-found reply arrives in the same `{detail}` envelope as a real
 * refusal rather than as a bare framework 404.
 */
const CORE_ROUTE_NOT_FOUND = "The requested route does not exist.";

/**
 * Routes that confirm the current password, where a `401` has two meanings. A dead
 * token comes with `WWW-Authenticate`, as `createAuthenticate` sends it; a refusal by
 * the erasure service does not, and may have more than one cause. Core's words are
 * not parsed to tell them apart.
 */
function isErasureRefusal(path: string, response: Response): boolean {
  return (
    path === "/auth/account-erasure" &&
    response.status === 401 &&
    !response.headers.has("www-authenticate")
  );
}

/**
 * True for a `404` that means "this app called a route the backend does not
 * serve", as opposed to one that means "no such record".
 *
 * The two are worth telling apart because the frontend deliberately returns
 * `404` for a record in another building (`docs/BACKEND-CONTRACT.md` §3.3), so
 * a blanket "404 means unimplemented" would report a working access rule as a
 * missing endpoint.
 *
 * Two shapes qualify. A `404` with no `detail` at all came from a framework or
 * a proxy rather than from an endpoint, since §3.1 requires the envelope. And
 * Core's own not-found sentence, matched literally: it is the one case where
 * the envelope is present and still means "no such route". Matching a sentence
 * is brittle, and it is worth it — without it every unbuilt endpoint reached
 * the screen as Core's bare wording, naming neither the route nor the fact that
 * nothing is broken.
 */
export function isRouteMissing(status: number, detail: string | null): boolean {
  return status === 404 && (detail === null || detail === CORE_ROUTE_NOT_FOUND);
}

/**
 * What to tell someone when the backend refused without explaining itself.
 *
 * Only reached when `detail` is absent, which for a well-behaved endpoint does
 * not happen — §3.1 of the contract requires it. So these are the sentences for
 * a reply that came from a framework or a proxy rather than from Agora, and
 * they say what the person can do rather than which layer produced them.
 */
function unexplainedFailure(status: number): string {
  if (status === 401 || status === 403) {
    return "You are not allowed to do that.";
  }
  if (status === 409) {
    return "That conflicts with something that already exists.";
  }
  if (status === 429) {
    return "Too many requests. Wait a moment and try again.";
  }
  if (status >= 500) {
    return "The backend failed while handling that request. Try again in a moment.";
  }
  return "That request could not be completed.";
}

/** Names the status the backend actually answered, for the person reading it. */
function withStatus(message: string, status: number): string {
  return `${message} (HTTP ${status})`;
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
  // A query can hold what no log may: Core's list cursor carries the account's id.
  const loggedPath = path.split("?")[0];

  const base = upstreamBase();
  if (!base) {
    logUpstreamFailure(method, loggedPath, "no backend address: AGORA_API_URL is not set");
    throw new ApiError(
      500,
      withDeveloperHint(
        "Agora is not set up to reach its backend. Nothing you did caused this — " +
          "it needs an administrator.",
        "set AGORA_API_URL, or USE_MOCK_DATA=true for the demo store",
      ),
    );
  }

  const url = `${base}${path}`;
  const loggedUrl = `${base}${loggedPath}`;

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      headers: {
        // Only when something is actually being sent. Fastify refuses an empty
        // body that declares a JSON content type, so announcing it on a
        // bodiless DELETE turned every revoke into a `400` naming nothing.
        ...(rest.body === undefined || rest.body === null
          ? {}
          : { "Content-Type": "application/json" }),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...headers,
      },
      // Server-to-server call inside the deployment; nothing here is cacheable
      // because every response is scoped to one viewer and one building.
      cache: "no-store",
    });
  } catch (cause) {
    // Nothing answered: the port is closed, the host does not resolve, or the
    // connection timed out. The cause is the only thing that tells those apart
    // and the throw below discards it, so it goes to the log first.
    //
    // 503 and not 501: the endpoint may well exist and work — the service is
    // simply not reachable right now, which is a temporary condition worth
    // retrying. Reporting it as "not implemented" would send whoever reads the
    // status looking for missing code instead of a stopped container.
    logUpstreamFailure(method, loggedPath, "no response from the backend", { url: loggedUrl, cause });
    throw new UpstreamUnreachableError(
      withDeveloperHint(
        "Agora cannot reach its backend right now. This is usually temporary — " +
          "try again in a moment.",
        `nothing answered at ${loggedUrl}`,
      ),
    );
  }

  if (response.status === 204) return undefined as T;

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON reply — `detail` stays null, which is itself informative below.
  }

  const detail = readDetail(body);

  if (isErasureRefusal(path, response)) {
    throw new ErasureRefusedError(detail ?? unexplainedFailure(response.status));
  }

  if (response.status === 401 && !isUnauthenticatedRoute(path)) {
    // A 401 on any route that expects a credential means the session can no
    // longer act, whether this app sent a dead token or sent none because the
    // refresh family had run out. Both end the same way and "sign in again" is
    // the honest instruction for both.
    //
    // The exception is the handful of routes that are *supposed* to be called
    // without a credential — they are how one is obtained. There a 401 means
    // the password was wrong, and rewriting that into "your session has
    // expired" would tell someone who never had a session that theirs ran out.
    logUpstreamFailure(method, loggedPath, "401: the session cannot act upstream", { url: loggedUrl });
    throw new ApiError(401, "Your session has expired. Sign in again.");
  }

  if (isRouteMissing(response.status, detail)) {
    // The backend is up and answering — it simply serves no such route. Said
    // plainly, because "not built yet" and "broken" call for different people.
    // A warning inside a page render: the read there is optional, the page goes
    // on without it, and development replays a render's console in the browser,
    // where an error for a known gap would read as a fault of the page.
    logUpstreamFailure(
      method,
      loggedPath,
      "404: the backend serves no such route",
      { url: loggedUrl },
      renderCredential.getStore() === undefined ? "error" : "warn",
    );
    throw new ApiError(
      501,
      withDeveloperHint(
        withStatus(
          "This part of Agora is not available yet. The service is running, but " +
            "this feature has not been built on it.",
          response.status,
        ),
        `from ${method} ${loggedPath} — not implemented upstream`,
      ),
    );
  }

  if (!response.ok) {
    // A `detail` is the backend's own words, written for the person who will
    // read them (§3.1). The status is added in every build, so someone reporting
    // a problem can say what came back, and not only that something failed. The
    // routes that obtain a credential are the exception: a wrong password is an
    // answer, not a fault. In development the route is appended as well.
    const message = detail ?? unexplainedFailure(response.status);
    logUpstreamFailure(method, loggedPath, `${response.status}: ${message}`, { url: loggedUrl });
    throw new ApiError(
      response.status,
      withDeveloperHint(
        isUnauthenticatedRoute(path) ? message : withStatus(message, response.status),
        `from ${method} ${loggedPath}`,
      ),
    );
  }

  return body as T;
}
