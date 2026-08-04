import "server-only";

import { ApiError } from "@/lib/mock/store";

/**
 * The seam between the in-memory store and the real backend.
 *
 * Shape of the migration: the browser always talks to this origin. A Route
 * Handler under `src/app/api/**` either answers from the store (today) or
 * forwards to the backend (once that domain is live). Nothing on the client
 * changes either way — no CORS, no cross-site cookie, no call-site edits.
 *
 * See `docs/MIGRATION.md` for the step-by-step per domain.
 */

/** Every part of the API that can be migrated independently. */
export type ApiDomain =
  | "session"
  | "dashboard"
  | "motions"
  | "bylaws"
  | "proposals"
  | "residents"
  | "notifications"
  | "search"
  | "admin"
  | "settings"
  | "chat";

function upstreamBase(): string | null {
  const raw = process.env.AGORA_API_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

function liveDomains(): Set<string> {
  return new Set(
    (process.env.AGORA_LIVE_DOMAINS ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean),
  );
}

/**
 * True when this domain should be forwarded to the real backend. Requires both
 * a base URL and an explicit opt-in, so setting `AGORA_API_URL` alone never
 * silently changes behaviour.
 */
export function isLive(domain: ApiDomain): boolean {
  return upstreamBase() !== null && liveDomains().has(domain);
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
 * It is empty today because nothing issues one: the session cookie is signed
 * by this app, not by the backend. When auth migrates (see
 * `src/lib/auth/provider.ts`), the backend's access token gets stored in that
 * same cookie and returned from here — every proxied route picks it up without
 * being touched, and refresh-on-401 belongs here too.
 */
export function upstreamAuth(_viewer: { userId: string }): { accessToken?: string } {
  return {};
}

/**
 * Forwards a request to the backend and returns its JSON body.
 *
 * The viewer's identity travels as a bearer token, never as a body field, so
 * an endpoint cannot be tricked into acting as someone else. Errors come back
 * as `ApiError`, which `withSession` already converts into the `{ detail }`
 * envelope, so a proxied route and a store-backed route fail identically.
 */
export async function proxyJson<T>(
  path: string,
  init: RequestInit & { accessToken?: string } = {},
): Promise<T> {
  const base = upstreamBase();
  if (!base) {
    throw new ApiError(500, "AGORA_API_URL is not configured.");
  }

  const { accessToken, headers, ...rest } = init;

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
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
  } catch {
    throw new ApiError(502, "The backend did not respond.");
  }

  if (response.status === 204) return undefined as T;

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON response — readDetail falls back to the status line.
  }

  if (!response.ok) {
    throw new ApiError(response.status, readDetail(body, response.status));
  }

  return body as T;
}
