import "server-only";

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";

import { isAuthIdentity, type AuthIdentity } from "@/lib/api/types";
import { coreRefresh } from "@/lib/auth/core-client";
import {
  SESSION_COOKIE,
  SESSION_RENEW_AFTER_FRACTION,
  getSessionSecret,
  sessionIdleSeconds,
} from "@/lib/auth/secret";

export { SESSION_COOKIE };

/**
 * The Core backend's credentials, held on the viewer's behalf.
 *
 * They live inside this app's own httpOnly cookie rather than being handed to
 * the browser: the browser never calls the backend directly, so a token in
 * client-side JavaScript would be a credential with no use and every risk.
 *
 * Both timestamps are millisecond epochs, and they answer different questions.
 * `expiresAt` is fifteen minutes away and is renewed by spending
 * `refreshToken`; nothing outside this file ever notices it move.
 * `refreshExpiresAt` is the family's ceiling — thirty days, fixed at login and
 * unmoved by rotation — and is the real limit on how long this session can be
 * kept alive without signing in again. `sessionDeadline` reads it.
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

/**
 * When a session signed right now would expire.
 *
 * Two limits, and the earlier wins:
 *
 * - the **idle window** (`sessionIdleSeconds`), which activity pushes forward
 * - the **refresh family's** expiry, which nothing can push forward
 *
 * The second is the real ceiling and is Core's to state, not ours to guess: it
 * arrives as `refreshExpiresAt` on every login and refresh. Once it passes, the
 * session cannot act upstream no matter what this cookie says, so a cookie that
 * outlived it would only be a promise this app cannot keep.
 *
 * With no credential — the demo store — there is no ceiling and the idle window
 * is the whole rule.
 */
function sessionDeadline(upstream?: UpstreamCredential | null): number {
  const idleDeadline = Date.now() + sessionIdleSeconds() * 1000;
  if (!upstream) return idleDeadline;

  return Math.min(idleDeadline, upstream.refreshExpiresAt);
}

/**
 * Signs a session and writes the cookie, both expiring at the same moment.
 *
 * One function rather than two because the two values have to agree: a cookie
 * that outlives its token leaves the browser sending something the server will
 * refuse, and a token that outlives its cookie is simply never seen again.
 */
export async function issueSession(
  identity: AuthIdentity,
  upstream?: UpstreamCredential | null,
): Promise<void> {
  const deadline = sessionDeadline(upstream);
  const payload: SessionPayload = upstream
    ? { ...identity, upstream }
    : { ...identity };

  const token = await new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(deadline / 1000))
    .sign(getSessionSecret());

  const maxAge = Math.max(0, Math.floor((deadline - Date.now()) / 1000));

  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  });
}

/**
 * Whether the credential block is one this build knows how to use.
 *
 * A cookie outlives a deploy, so a session signed before `refreshToken` was
 * added still verifies and still looks complete. Without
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
 * How long a spent refresh credential still maps to its successor.
 *
 * `refreshesInFlight` covers requests that arrive while a refresh runs. It does not
 * cover one that the browser sent with the old cookie a moment before the new cookie
 * reached it, and that arrives after the refresh finished: a second vote, a second tab.
 * That request would spend the old credential again, and Core would revoke the whole
 * family. So for a minute it gets the successor instead, with the cookie re-issued.
 *
 * Only a holder of the signed old cookie can ask, and that cookie already carried an
 * access token good for minutes, so this hands out nothing a thief did not have.
 */
const SUCCESSOR_GRACE_MS = 60_000;

const recentSuccessors = new Map<string, { next: UpstreamCredential; until: number }>();

function rememberSuccessor(spent: string, next: UpstreamCredential): void {
  const now = Date.now();
  for (const [token, entry] of recentSuccessors) {
    if (entry.until <= now) recentSuccessors.delete(token);
  }
  recentSuccessors.set(spent, { next, until: now + SUCCESSOR_GRACE_MS });
}

/**
 * Drops every remembered successor in the family of `refreshToken`, in both
 * directions along the chain, and returns the family's refresh credentials. After a
 * sign-out the grace path must not hand back a credential: Core has revoked the
 * family, but an access token stays valid until it expires, so a cached successor
 * would quietly undo the sign-out.
 */
function forgetSuccessors(refreshToken: string): Set<string> {
  const family = new Set([refreshToken]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [spent, { next }] of recentSuccessors) {
      if (family.has(spent) || family.has(next.refreshToken)) {
        recentSuccessors.delete(spent);
        family.add(spent).add(next.refreshToken);
        grew = true;
      }
    }
  }
  return family;
}

/**
 * Refreshes that were still waiting for Core when their session signed out.
 *
 * Core may have committed such a refresh before the sign-out revoked the family, with
 * the answer still on its way. When it arrives, its successor is neither remembered
 * nor written to a cookie: that would sign the viewer back in. An entry lives only as
 * long as its refresh, so the set holds nothing once Core has answered.
 */
const signedOutInFlight = new Set<string>();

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
 * How long a token must stay good for a page render to use it. A render can take a
 * few seconds against a slow Core, and a token refused halfway is a page with a hole.
 */
const RENDER_TOKEN_MARGIN_MS = 60_000;

/**
 * The access token as stored, if it stays good for another minute. Never refreshes.
 *
 * For page renders. A render cannot write cookies, so a refresh there would spend the
 * refresh credential and lose its successor. The browser's next request would then
 * send the spent one, and Core, seeing a replay, revokes the whole family: the viewer
 * is signed out. Null means "let the browser ask": its Route Handlers can refresh.
 */
export async function peekLiveAccessToken(): Promise<string | null> {
  const credential = (await readPayload())?.upstream;
  if (!credential || credential.expiresAt - RENDER_TOKEN_MARGIN_MS <= Date.now()) return null;
  return credential.accessToken;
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

  const recent = recentSuccessors.get(credential.refreshToken);
  if (recent && recent.until > Date.now()) {
    await issueSession(identity, recent.next);
    return recent.next;
  }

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

    // Signed out while Core was answering: the successor belongs to a revoked family.
    if (signedOutInFlight.has(credential.refreshToken)) return null;

    rememberSuccessor(credential.refreshToken, next);
    await issueSession(identity, next);
    return next;
  })();

  refreshesInFlight.set(credential.refreshToken, attempt);
  try {
    return await attempt;
  } finally {
    refreshesInFlight.delete(credential.refreshToken);
    signedOutInFlight.delete(credential.refreshToken);
  }
}

/**
 * Pushes an active session's idle window forward.
 *
 * This is what makes the window *idle* rather than absolute: without it a
 * session would expire on a fixed schedule regardless of whether anyone was
 * using it, which is the behaviour that interrupts people mid-sentence.
 *
 * Called from `withSession` and `withScope`, so "activity" means an
 * authenticated API call. That is the right signal: every screen in the app
 * fetches through TanStack Query, so anyone actually doing something produces
 * several per minute, while a tab left open on a rendered page produces none.
 *
 * Cheap by design. It re-signs only once the session is past half its window
 * (`SESSION_RENEW_AFTER_FRACTION`), so a burst of parallel requests writes one
 * cookie between them rather than one each.
 *
 * Never extends past the ceiling: `issueSession` caps every deadline at
 * `refreshExpiresAt`, so this can postpone a sign-in but not abolish one.
 */
export async function touchSession(): Promise<void> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return;

  let claims;
  try {
    claims = await jwtVerify(token, getSessionSecret());
  } catch {
    return;
  }

  const issuedAt = claims.payload.iat;
  if (typeof issuedAt !== "number") return;
  if (!isAuthIdentity(claims.payload)) return;

  const window = sessionIdleSeconds() * 1000;
  const age = Date.now() - issuedAt * 1000;
  if (age < window * SESSION_RENEW_AFTER_FRACTION) return;

  const session = claims.payload as SessionPayload;
  const upstream = isUsableCredential(session.upstream) ? session.upstream : null;

  // A session that can no longer act upstream is not one to extend — the next
  // call will ask it to sign in anyway, and renewing would only delay that.
  if (upstream && upstream.refreshExpiresAt <= Date.now()) return;

  const { upstream: _upstream, ...identity } = session;
  await issueSession(identity, upstream);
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

/**
 * Ends the session here. Sign-out and account erasure both come through this, so
 * it is also where the session's family leaves the successor grace path, and where
 * a refresh of that family still waiting for Core is told not to sign anyone back in.
 */
export async function clearSessionCookie(): Promise<void> {
  const refreshToken = (await readPayload())?.upstream?.refreshToken;
  if (refreshToken) {
    for (const token of forgetSuccessors(refreshToken)) {
      if (refreshesInFlight.has(token)) signedOutInFlight.add(token);
    }
  }
  (await cookies()).delete(SESSION_COOKIE);
}
