/**
 * Shared between the Node runtime (Server Actions, Route Handlers) and the
 * edge runtime (proxy/middleware), so it must not import `next/headers`.
 */

export const SESSION_COOKIE = "session";

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 8;

/**
 * Dev fallback so a fresh clone runs without an .env file. It is checked into
 * the repository, so it is not a secret at all — anyone can forge a session
 * cookie signed with it.
 */
const DEV_SECRET = "agora-mvp-dev-secret-do-not-use-in-production";

/**
 * Refuses to fall back in production.
 *
 * Signing session cookies with a value published in the repository would let
 * anyone mint an administrator's session, and a deployment missing one
 * environment variable is exactly how that happens quietly. Failing the
 * request is loud, and loud is the only safe direction here.
 */
export function getSessionSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "JWT_SECRET is not set. Session cookies cannot be signed with the " +
          "development fallback outside development.",
      );
    }
    return new TextEncoder().encode(DEV_SECRET);
  }

  return new TextEncoder().encode(secret);
}
