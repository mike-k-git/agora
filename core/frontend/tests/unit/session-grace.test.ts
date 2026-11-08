import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import type { AuthIdentity } from "@/lib/api/types";
import {
  clearSessionCookie,
  getUpstreamCredential,
  issueSession,
  SESSION_COOKIE,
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

beforeEach(() => {
  jar.clear();
  refreshes = 0;
  process.env.AGORA_API_URL = "http://core.test";
  globalThis.fetch = (async () => {
    refreshes += 1;
    return Response.json({
      accessToken: `next-access-${refreshes}`,
      refreshToken: `next-refresh-${refreshes}`,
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
    assert.equal(refreshes, 2, "Core was asked, and refused");
    assert.equal(jar.get(SESSION_COOKIE), oldCookie, "no session was issued from the cache");
  });

  test("clears the whole chain, not only the last link", async () => {
    const firstCookie = await signInExpired("chain-1");
    await getUpstreamCredential();
    // A second refresh within the minute: chain-1 -> next-refresh-1 -> next-refresh-2.
    await issueSession(identity, {
      accessToken: "next-access-1",
      expiresAt: Date.now() - 1_000,
      refreshToken: "next-refresh-1",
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
    assert.equal(refreshes, 4, "both old cookies went to Core, and Core refused them");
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

    // Nor was it remembered: the old cookie, sent again, goes to Core and is refused.
    globalThis.fetch = (async () => {
      refreshes += 1;
      return Response.json({ detail: "Refresh credential is invalid." }, { status: 401 });
    }) as typeof fetch;
    jar.set(SESSION_COOKIE, oldCookie);
    assert.equal(await getUpstreamCredential(), null);
    assert.equal(refreshes, 2);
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
