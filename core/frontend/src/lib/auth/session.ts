import "server-only";

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";

import { isAuthIdentity, type AuthIdentity } from "@/lib/api/types";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  getSessionSecret,
} from "@/lib/auth/secret";

export { SESSION_COOKIE };

/**
 * The Core backend's access token, held on the viewer's behalf.
 *
 * It lives inside this app's own httpOnly cookie rather than being handed to
 * the browser: the browser never calls the backend directly, so a token in
 * client-side JavaScript would be a credential with no use and every risk.
 *
 * `expiresAt` is a millisecond epoch, and is soon — fifteen minutes, against
 * the session's eight hours. Nothing renews it because the backend has no
 * refresh endpoint yet; see `docs/BACKEND-CONTRACT.md`.
 */
export type UpstreamCredential = {
  accessToken: string;
  expiresAt: number;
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

async function readPayload(): Promise<SessionPayload | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getSessionSecret());
    return isAuthIdentity(payload) ? (payload as SessionPayload) : null;
  } catch {
    return null;
  }
}

/** Reads and verifies the session cookie. Returns null when signed out. */
export async function getSession(): Promise<AuthIdentity | null> {
  const payload = await readPayload();
  if (!payload) return null;

  const { upstream: _upstream, ...identity } = payload;
  return identity;
}

/**
 * The backend credential for the current session, or null.
 *
 * Null once the token has expired, rather than a string that is about to be
 * refused: a caller seeing null can fail clearly, whereas one that sends a
 * dead token gets a `401` from three layers away.
 */
export async function getUpstreamCredential(): Promise<UpstreamCredential | null> {
  const payload = await readPayload();
  if (!payload?.upstream) return null;

  return payload.upstream.expiresAt > Date.now() ? payload.upstream : null;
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
