import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import type { AuthIdentity } from "@/lib/api/types";
import {
  clearSessionCookie,
  getUpstreamCredential,
  issueSession,
  reissueSession,
  SESSION_COOKIE,
  touchSession,
} from "@/lib/auth/session";

const jar = new Map<string, string>();
(globalThis as { testCookies?: Map<string, string> }).testCookies = jar;

const identity: AuthIdentity = {
  userId: "11111111-1111-4111-8111-111111111111",
  name: null,
  email: "owner@example.test",
  panel: "resident",
  activeOrgId: null,
  activeUnitId: null,
  memberships: [],
};

const realFetch = globalThis.fetch;
const realNow = Date.now;
let refreshes = 0;
// Refresh credentials are unique in life, and sign-out is remembered per credential.
let run = 0;

beforeEach(() => {
  jar.clear();
  refreshes = 0;
  run += 1;
  process.env.AGORA_API_URL = "http://core.test";
  globalThis.fetch = (async () => {
    refreshes += 1;
    return Response.json({
      accessToken: `next-access-${refreshes}`,
      refreshToken: `next-refresh-${run}-${refreshes}`,
      tokenType: "Bearer",
      expiresIn: 900,
      refreshExpiresAt: new Date(realNow() + 86_400_000).toISOString(),
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
  delete process.env.AGORA_API_URL;
});

/** A session whose access token has run out, so the next upstream call refreshes. */
async function signInExpired(refreshToken: string): Promise<string> {
  await issueSession(identity, {
    accessToken: "old-access",
    expiresAt: Date.now() - 1_000,
    refreshToken,
    refreshExpiresAt: Date.now() + 86_400_000,
  });
  return jar.get(SESSION_COOKIE)!;
}

describe("a request that arrives with the cookie a refresh just replaced", () => {
  test("gets the successor, and the spent credential is not sent to Core again", async () => {
    const oldCookie = await signInExpired("spent-grace-1");

    assert.equal((await getUpstreamCredential())?.accessToken, "next-access-1");
    // The browser sent this one before the new cookie reached it.
    jar.set(SESSION_COOKIE, oldCookie);
    assert.equal((await getUpstreamCredential())?.accessToken, "next-access-1");

    assert.equal(refreshes, 1);
    assert.notEqual(jar.get(SESSION_COOKIE), oldCookie, "the late answer carries the new cookie too");
  });

  test("only for a minute: after that the old cookie is just old", async () => {
    const oldCookie = await signInExpired("spent-grace-2");
    await getUpstreamCredential();

    Date.now = () => realNow() + 61_000;
    jar.set(SESSION_COOKIE, oldCookie);
    await getUpstreamCredential();

    assert.equal(refreshes, 2, "Core decides, and on a real Core that is a replay");
  });
});

describe("after sign-out, a late request with an old cookie", () => {
  test("gets no credential from the grace path, and no new cookie", async () => {
    const oldCookie = await signInExpired("spent-after-logout");
    assert.equal((await getUpstreamCredential())?.accessToken, "next-access-1");

    // Sign-out: Core revokes the family, then the cookie is cleared here.
    await clearSessionCookie();
    assert.equal(jar.has(SESSION_COOKIE), false);

    // Core refuses a revoked family, as it would after logout.
    globalThis.fetch = (async () => {
      refreshes += 1;
      return Response.json({ detail: "Refresh credential is invalid." }, { status: 401 });
    }) as typeof fetch;

    jar.set(SESSION_COOKIE, oldCookie);
    assert.equal(await getUpstreamCredential(), null, "the cached successor is gone");
    assert.equal(refreshes, 1, "the signed-out credential is not sent to Core again");
    assert.equal(jar.get(SESSION_COOKIE), oldCookie, "no session was issued from the cache");
  });

  test("clears the whole chain, not only the last link", async () => {
    const firstCookie = await signInExpired("chain-1");
    await getUpstreamCredential();
    // A second refresh within the minute: chain-1 -> next-refresh-1 -> next-refresh-2.
    await issueSession(identity, {
      accessToken: "next-access-1",
      expiresAt: Date.now() - 1_000,
      refreshToken: `next-refresh-${run}-1`,
      refreshExpiresAt: Date.now() + 86_400_000,
    });
    const secondCookie = jar.get(SESSION_COOKIE)!;
    await getUpstreamCredential();
    assert.equal(refreshes, 2);

    await clearSessionCookie();
    globalThis.fetch = (async () => {
      refreshes += 1;
      return Response.json({ detail: "Refresh credential is invalid." }, { status: 401 });
    }) as typeof fetch;

    for (const cookie of [firstCookie, secondCookie]) {
      jar.set(SESSION_COOKIE, cookie);
      assert.equal(await getUpstreamCredential(), null);
    }
    assert.equal(refreshes, 2, "neither old cookie was sent to Core again");
  });
});

/**
 * Holds Core's answer to the next refresh until `release`. `asked` settles once the
 * request has reached Core, which is the moment the refresh is in flight.
 */
function holdRefreshAnswer() {
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const asked = new Promise<void>((resolve) => (reached = resolve));
  const answering = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    reached();
    await held;
    return answering(...args);
  }) as typeof fetch;
  return { asked, release, answering };
}

describe("a refresh still waiting for Core when the session signs out", () => {
  test("does not bring the session back when Core's answer arrives", async () => {
    const oldCookie = await signInExpired("deferred-1");

    // Core commits the refresh, and its answer is held up on the way back.
    const core = holdRefreshAnswer();
    const refreshing = getUpstreamCredential();
    await core.asked;

    // Sign-out reads the same cookie: the refresh has not written its successor yet.
    await clearSessionCookie();
    assert.equal(jar.has(SESSION_COOKIE), false);

    core.release();
    assert.equal(await refreshing, null, "the late successor is not handed out");
    assert.equal(refreshes, 1);
    assert.equal(jar.has(SESSION_COOKIE), false, "no cookie was issued after sign-out");

    // Nor was it remembered, and the old cookie, sent again, gets nothing.
    jar.set(SESSION_COOKIE, oldCookie);
    assert.equal(await getUpstreamCredential(), null);
    assert.equal(refreshes, 1);
  });

  test("leaves the next refresh of a live session alone", async () => {
    await signInExpired("deferred-2");
    const core = holdRefreshAnswer();
    const refreshing = getUpstreamCredential();
    await core.asked;
    await clearSessionCookie();
    core.release();
    await refreshing;

    globalThis.fetch = core.answering;
    await signInExpired("deferred-3");
    assert.equal((await getUpstreamCredential())?.accessToken, "next-access-2");
    assert.ok(jar.has(SESSION_COOKIE));
  });
});

/**
 * Holds one call to `cookies()`, after skipping `skip` calls. `asked` settles when
 * the held call is made: the session cookie is signed, and about to be written.
 */
function holdCookieWrite(skip = 0) {
  const g = globalThis as { testCookiesHold?: () => Promise<void> | undefined };
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const asked = new Promise<void>((resolve) => (reached = resolve));
  let calls = 0;
  g.testCookiesHold = () => {
    if (calls++ < skip) return undefined;
    g.testCookiesHold = undefined;
    reached();
    return held;
  };
  return { asked, release };
}

describe("a sign-out while a session cookie is being written", () => {
  test("a fresh refresh writes nothing, and hands out nothing", async () => {
    const oldCookie = await signInExpired("window-1");
    const answering = globalThis.fetch;
    let hold!: ReturnType<typeof holdCookieWrite>;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      // Core has answered; the next cookie call is the one that writes the successor.
      hold = holdCookieWrite();
      return answering(...args);
    }) as typeof fetch;

    const refreshing = getUpstreamCredential();
    while (!hold) await new Promise((resolve) => setImmediate(resolve));
    await hold.asked;

    await clearSessionCookie();
    assert.equal(jar.has(SESSION_COOKIE), false);

    hold.release();
    assert.equal(await refreshing, null, "the successor is not handed out");
    assert.equal(jar.has(SESSION_COOKIE), false, "no cookie after sign-out");

    jar.set(SESSION_COOKIE, oldCookie);
    assert.equal(await getUpstreamCredential(), null, "nor was it remembered");
    assert.equal(refreshes, 1);
  });

  test("a successor from the grace path writes nothing, and hands out nothing", async () => {
    const oldCookie = await signInExpired("window-2");
    assert.equal((await getUpstreamCredential())?.accessToken, "next-access-1");
    const newCookie = jar.get(SESSION_COOKIE)!;

    // A late request with the old cookie: one cookie call to read it, the next to write.
    jar.set(SESSION_COOKIE, oldCookie);
    const hold = holdCookieWrite(1);
    const late = getUpstreamCredential();
    await hold.asked;

    // The browser signs out with the cookie it holds now.
    jar.set(SESSION_COOKIE, newCookie);
    await clearSessionCookie();

    hold.release();
    assert.equal(await late, null, "the cached successor is not handed out");
    assert.equal(jar.has(SESSION_COOKIE), false, "no cookie after sign-out");
    assert.equal(refreshes, 1);
  });

  test("a renewal of the idle window writes nothing", async () => {
    await issueSession(identity, {
      accessToken: "live-access",
      expiresAt: Date.now() + 900_000,
      refreshToken: "window-3",
      refreshExpiresAt: Date.now() + 86_400_000,
    });
    // Past half of the idle window, so the next request renews the cookie.
    Date.now = () => realNow() + 40 * 60_000;

    const hold = holdCookieWrite(1);
    const renewing = touchSession();
    await hold.asked;
    await clearSessionCookie();
    hold.release();
    await renewing;

    assert.equal(jar.has(SESSION_COOKIE), false);
  });

  test("an action that changes the identity writes nothing after sign-out", async () => {
    await issueSession(identity, {
      accessToken: "live-access",
      expiresAt: Date.now() + 900_000,
      refreshToken: "window-4",
      refreshExpiresAt: Date.now() + 86_400_000,
    });
    const oldCookie = jar.get(SESSION_COOKIE)!;
    await clearSessionCookie();

    // The action read its session before the sign-out, and writes after it.
    jar.set(SESSION_COOKIE, oldCookie);
    assert.equal(await reissueSession({ ...identity, activeUnitId: "u-2" }), false);
    assert.equal(jar.get(SESSION_COOKIE), oldCookie, "not rewritten");
  });
});
