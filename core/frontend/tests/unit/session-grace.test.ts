import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import type { AuthIdentity } from "@/lib/api/types";
import { getUpstreamCredential, issueSession, SESSION_COOKIE } from "@/lib/auth/session";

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
