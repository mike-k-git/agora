/**
 * Shared between the Node runtime (Server Actions, Route Handlers) and the
 * edge runtime (proxy/middleware), so it must not import `next/headers`.
 */

export const SESSION_COOKIE = "session";

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 8;

/**
 * Dev fallback so a fresh clone runs without an .env file. Any real deployment
 * must set JWT_SECRET — the fallback is not a secret and is only ever used
 * against the in-memory demo store.
 */
const DEV_SECRET = "agora-mvp-dev-secret-do-not-use-in-production";

export function getSessionSecret(): Uint8Array {
  return new TextEncoder().encode(process.env.JWT_SECRET || DEV_SECRET);
}
