/**
 * Shared between the Node runtime (Server Actions, Route Handlers) and the
 * edge runtime (proxy/middleware), so it must not import `next/headers`.
 */

export const SESSION_COOKIE = "session";

/**
 * How long a session survives **without activity**, in seconds.
 *
 * This is the only session lifetime this app decides for itself, and it is
 * deliberately the *idle* one rather than an absolute one. A fixed lifetime has
 * to be wrong in both directions at once: long enough that an abandoned laptop
 * stays signed in, short enough that it interrupts someone mid-sentence. An
 * idle window is short for the abandoned laptop and invisible to the person
 * still working, because activity keeps pushing it forward.
 *
 * The **absolute** ceiling is not configured here. Core already states it on
 * every login and refresh (`refreshExpiresAt`, 30 days at the time of writing),
 * and a second copy in an environment variable would be a second source of
 * truth about when a session dies — one that drifts silently the day either
 * side changes. `signSession` reads it from the credential instead.
 *
 * Override with `AGORA_SESSION_IDLE_MINUTES`. One hour is the default because
 * it is long enough to cover a meeting and short enough that a shared machine
 * is not left open for a working day.
 */
const DEFAULT_SESSION_IDLE_MINUTES = 60;

const MIN_SESSION_IDLE_MINUTES = 5;
const MAX_SESSION_IDLE_MINUTES = 60 * 24;

export function sessionIdleSeconds(): number {
  const raw = process.env.AGORA_SESSION_IDLE_MINUTES?.trim();
  if (!raw) return DEFAULT_SESSION_IDLE_MINUTES * 60;

  const minutes = Number(raw);

  // A misspelled value must not silently become a session that never expires,
  // nor one that expires between two clicks. Both are worse than the default,
  // and neither would be noticed until someone was already affected.
  if (
    !Number.isFinite(minutes) ||
    minutes < MIN_SESSION_IDLE_MINUTES ||
    minutes > MAX_SESSION_IDLE_MINUTES
  ) {
    throw new Error(
      `AGORA_SESSION_IDLE_MINUTES must be a number between ` +
        `${MIN_SESSION_IDLE_MINUTES} and ${MAX_SESSION_IDLE_MINUTES}; got "${raw}".`,
    );
  }

  return Math.round(minutes) * 60;
}

/**
 * How much of the idle window may pass before an active session is re-issued.
 *
 * Half. Re-issuing on every request would write a cookie on each of the several
 * calls a page makes; waiting until the last moment would leave no margin for a
 * request already in flight. Halfway guarantees that anyone doing anything at
 * all is renewed long before they could expire, at roughly one cookie write per
 * half-window.
 */
export const SESSION_RENEW_AFTER_FRACTION = 0.5;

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
