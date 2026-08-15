import "server-only";

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";

import { isAuthIdentity, type AuthIdentity } from "@/lib/api/types";
import { coreRefresh } from "@/lib/auth/core-client";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  getSessionSecret,
} from "@/lib/auth/secret";

export { SESSION_COOKIE };

/**
 * The Core backend's credentials, held on the viewer's behalf.
 *
 * They live inside this app's own httpOnly cookie rather than being handed to
 * the browser: the browser never calls the backend directly, so a token in
 * client-side JavaScript would be a credential with no use and every risk.
 *
 * Both timestamps are millisecond epochs. `expiresAt` is soon — fifteen
 * minutes, against the session's eight hours — and is renewed by spending
 * `refreshToken`. `refreshExpiresAt` is the family's fixed ceiling and does not
 * move when a credential rotates, so it is the real limit on how long a session
 * can be kept alive without signing in again.
 */
export type UpstreamCredential = {
  accessToken: string;
  expiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
};

/**
 * What the cookie carries.
 *
 * The identity stays at the top level so `src/proxy.ts` keeps reading it with
 * `isAuthIdentity`, and the credential hangs off a separate key that
 * `getSession` strips. Nothing reaching a client component is built by
 * spreading this — `toViewer` picks fields one at a time — but stripping here
 * means that guarantee does not depend on anyone remembering to.
 */
type SessionPayload = AuthIdentity & { upstream?: UpstreamCredential };

export async function signSession(
  identity: AuthIdentity,
  upstream?: UpstreamCredential | null,
): Promise<string> {
  const payload: SessionPayload = upstream
    ? { ...identity, upstream }
    : { ...identity };

  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(getSessionSecret());
}

/**
 * Whether the credential block is one this build knows how to use.
 *
 * A cookie outlives a deploy — eight hours of them — so a session signed before
 * `refreshToken` was added still verifies and still looks complete. Without
 * this check it would produce the worst possible state: signed in, unable to
 * act, and unable to reach the sign-in page because the proxy redirects anyone
 * holding a session away from it.
 *
 * Dropping the credential rather than the whole session is deliberate: the
 * identity is still true, and the first upstream call answers "sign in again",
 * which is the message that fits.
 */
function isUsableCredential(value: unknown): value is UpstreamCredential {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as UpstreamCredential;

  return (
    typeof candidate.accessToken === "string" &&
    typeof candidate.refreshToken === "string" &&
    typeof candidate.expiresAt === "number" &&
    typeof candidate.refreshExpiresAt === "number" &&
    Number.isFinite(candidate.refreshExpiresAt)
  );
}

async function readPayload(): Promise<SessionPayload | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(token, getSessionSecret()));
  } catch {
    return null;
  }

  if (!isAuthIdentity(payload)) return null;

  const session = payload as SessionPayload;
  return isUsableCredential(session.upstream)
    ? session
    : { ...session, upstream: undefined };
}

/** Reads and verifies the session cookie. Returns null when signed out. */
export async function getSession(): Promise<AuthIdentity | null> {
  const payload = await readPayload();
  if (!payload) return null;

  const { upstream: _upstream, ...identity } = payload;
  return identity;
}

/**
 * How long before expiry an access token is treated as already dead.
 *
 * A token with four seconds left will very likely be refused by the time the
 * request reaches Core, and a refusal costs a whole round trip plus a confusing
 * error. Refreshing slightly early is cheaper than being slightly late.
 */
const ACCESS_TOKEN_SKEW_MS = 30_000;

/**
 * Refreshes in flight, keyed by the credential being spent.
 *
 * Core **rotates** refresh credentials: each may be spent once, and a second
 * use is treated as a replay that revokes the entire family. A page that fires
 * four queries at once would otherwise spend the same credential four times and
 * sign the viewer out — so concurrent callers share one call and one result.
 *
 * Module scope, so this covers one Node process. Two instances behind a load
 * balancer can still race; Core's replay detection is the backstop, and the
 * consequence is a forced sign-in rather than a wrong answer. If the deployment
 * ever runs several instances, this belongs in a shared store.
 */
const refreshesInFlight = new Map<string, Promise<UpstreamCredential | null>>();

/**
 * The backend credential for the current session, refreshed if it is due.
 *
 * Null means the session can no longer act upstream — the refresh family
 * expired, or Core refused the credential — and the caller should treat that as
 * signed out rather than sending a token that is about to be refused.
 */
export async function getUpstreamCredential(): Promise<UpstreamCredential | null> {
  const payload = await readPayload();
  const credential = payload?.upstream;
  if (!payload || !credential) return null;

  if (credential.expiresAt - ACCESS_TOKEN_SKEW_MS > Date.now()) return credential;

  // The family's ceiling has passed: nothing left to spend, and asking would
  // only earn a 401.
  if (credential.refreshExpiresAt <= Date.now()) return null;

  const { upstream: _upstream, ...identity } = payload;
  return refreshUpstreamCredential(identity, credential);
}

/**
 * Spends the refresh credential, re-issues the session cookie, and returns the
 * successor.
 *
 * Re-issuing the cookie is the whole point: the new credential has to outlive
 * this request, and the cookie is the only place it is kept. Route Handlers may
 * set cookies, and every caller of `upstreamAuth` is one — a Server Component
 * cannot, which is why nothing here is reached from a page render.
 */
async function refreshUpstreamCredential(
  identity: AuthIdentity,
  credential: UpstreamCredential,
): Promise<UpstreamCredential | null> {
  const pending = refreshesInFlight.get(credential.refreshToken);
  if (pending) return pending;

  const attempt = (async (): Promise<UpstreamCredential | null> => {
    let bundle;
    try {
      bundle = await coreRefresh(credential.refreshToken);
    } catch {
      // Spent, expired, or a family Core revoked. None of those improve on a
      // retry, and the session is over either way.
      return null;
    }

    const next: UpstreamCredential = {
      accessToken: bundle.accessToken,
      expiresAt: Date.now() + bundle.expiresIn * 1000,
      refreshToken: bundle.refreshToken,
      refreshExpiresAt: Date.parse(bundle.refreshExpiresAt),
    };

    await setSessionCookie(await signSession(identity, next));
    return next;
  })();

  refreshesInFlight.set(credential.refreshToken, attempt);
  try {
    return await attempt;
  } finally {
    refreshesInFlight.delete(credential.refreshToken);
  }
}

/**
 * The refresh credential as stored, without refreshing it.
 *
 * Only sign-out needs this: it revokes the family and then discards the cookie,
 * so rotating first would spend a credential for nothing.
 */
export async function peekRefreshToken(): Promise<string | null> {
  const payload = await readPayload();
  return payload?.upstream?.refreshToken ?? null;
}

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
