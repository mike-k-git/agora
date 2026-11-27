import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import type { AuthIdentity } from "@/lib/api/types";

// `authProvider` picks Core or the demo store when it is first imported.
delete process.env.USE_MOCK_DATA;

/** A signed-in request: the cookie jar `tests/support/next-headers.mjs` reads. */
const jar = new Map<string, string>();
(globalThis as { testCookies?: Map<string, string> }).testCookies = jar;

const identity: AuthIdentity = {
  userId: "11111111-1111-4111-8111-111111111111",
  name: "Ada",
  email: "ada@example.test",
  panel: "resident",
  activeOrgId: null,
  activeUnitId: null,
  memberships: [],
};

const realFetch = globalThis.fetch;
let upstreamCalls = 0;
let sentTokens: (string | null)[] = [];

async function signIn(accessTokenLeftMs: number, refreshToken = "refresh") {
  const { issueSession } = await import("@/lib/auth/session");
  await issueSession(identity, {
    accessToken: "stored-access",
    expiresAt: Date.now() + accessTokenLeftMs,
    refreshToken,
    refreshExpiresAt: Date.now() + 3_600_000,
  });
}

beforeEach(() => {
  jar.clear();
  upstreamCalls = 0;
  sentTokens = [];
  process.env.AGORA_API_URL = "http://core.test";
  // Any call to Core, a refresh included, is counted and refused.
  globalThis.fetch = async (_input, init) => {
    upstreamCalls += 1;
    sentTokens.push(new Headers(init?.headers).get("authorization"));
    return new Response(JSON.stringify({ detail: "no" }), { status: 500 });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.AGORA_API_URL;
});

describe("prefetchForRender", () => {
  test("without a session nothing is read", async () => {
    const { prefetchForRender } = await import("@/lib/api/render");
    let reads = 0;
    const answered = await prefetchForRender(() => [
      { key: ["a"], read: async () => (reads += 1) },
    ]);
    assert.deepEqual(answered, []);
    assert.equal(reads, 0);
  });

  test("a token with less than a minute left is not used, and nothing is refreshed", async () => {
    const { prefetchForRender } = await import("@/lib/api/render");
    await signIn(45_000);
    let reads = 0;
    const answered = await prefetchForRender(() => [
      { key: ["a"], read: async () => (reads += 1) },
    ]);
    assert.deepEqual(answered, []);
    assert.equal(reads, 0);
    assert.equal(upstreamCalls, 0);
  });

  test("a live token is the only credential a read gets, and a failed read is left out", async () => {
    const { prefetchForRender } = await import("@/lib/api/render");
    const { upstreamAuth } = await import("@/lib/api/upstream");
    await signIn(10 * 60_000);

    const answered = await prefetchForRender((viewer) => [
      { key: ["auth"], read: () => upstreamAuth(viewer) },
      { key: ["page"], read: async () => ({ items: [1] }), infinite: true },
      {
        key: ["broken"],
        read: async () => {
          throw new Error("Core is down");
        },
      },
    ]);

    assert.deepEqual(answered, [
      { key: ["auth"], data: { accessToken: "stored-access" } },
      { key: ["page"], data: { pages: [{ items: [1] }], pageParams: [undefined] } },
    ]);
    assert.equal(upstreamCalls, 0);
  });

  test("outside a render, upstreamAuth reads the stored credential as before", async () => {
    const { upstreamAuth } = await import("@/lib/api/upstream");
    await signIn(10 * 60_000);
    assert.deepEqual(await upstreamAuth(identity), { accessToken: "stored-access" });
  });
});

describe("readForRender", () => {
  test("gives the value, or null when the read fails", async () => {
    const { readForRender } = await import("@/lib/api/render");
    await signIn(10 * 60_000);
    assert.equal(await readForRender(async (viewer) => viewer.email), "ada@example.test");
    assert.equal(
      await readForRender(async () => {
        throw new Error("no");
      }),
      null,
    );
  });

  test("gives null without a token it may use", async () => {
    const { readForRender } = await import("@/lib/api/render");
    await signIn(10_000);
    assert.equal(await readForRender(async () => "read"), null);
  });
});

describe("withRenderCredential", () => {
  // The render's token differs from the stored one, so each test fails when its guard
  // is removed: the stored token would come back, or Core would be asked to refresh.
  test("upstreamAuth hands out the render's token, not the stored one", async () => {
    const { withRenderCredential } = await import("@/lib/auth/session");
    const { upstreamAuth } = await import("@/lib/api/upstream");
    await signIn(10 * 60_000);
    assert.deepEqual(
      await withRenderCredential({ accessToken: "render-access" }, () => upstreamAuth(identity)),
      { accessToken: "render-access" },
    );
  });

  test("the auth provider sends the render's token to Core", async () => {
    const { withRenderCredential } = await import("@/lib/auth/session");
    const { authProvider } = await import("@/lib/auth/provider");
    await signIn(10 * 60_000);
    await withRenderCredential({ accessToken: "render-access" }, () =>
      authProvider.listOrganizationRequests(identity).catch(() => null),
    );
    assert.deepEqual(sentTokens, ["Bearer render-access"]);
  });

  test("getUpstreamCredential does not refresh inside a render", async () => {
    const { getUpstreamCredential, withRenderCredential } = await import("@/lib/auth/session");
    await signIn(-1_000, "refresh-render");
    const cookies = [...jar];
    const credential = await withRenderCredential({ accessToken: "render-access" }, () =>
      getUpstreamCredential(),
    );
    assert.equal(credential, null);
    assert.equal(upstreamCalls, 0);
    assert.deepEqual([...jar], cookies, "the session cookie is unchanged");
  });

  test("getUpstreamCredential hands out no stored token inside a render", async () => {
    const { getUpstreamCredential, withRenderCredential } = await import("@/lib/auth/session");
    await signIn(10 * 60_000);
    const credential = await withRenderCredential({ accessToken: "render-access" }, () =>
      getUpstreamCredential(),
    );
    assert.equal(credential, null);
    assert.ok(await getUpstreamCredential(), "outside the render the stored token is handed out");
  });

  test("outside a render the same due token is refreshed", async () => {
    const { getUpstreamCredential } = await import("@/lib/auth/session");
    await signIn(-1_000, "refresh-handler");
    await getUpstreamCredential();
    assert.equal(upstreamCalls, 1, "Core was asked for a refresh");
  });
});
