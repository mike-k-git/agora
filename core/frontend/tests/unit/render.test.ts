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

async function signIn(accessTokenLeftMs: number) {
  const { issueSession } = await import("@/lib/auth/session");
  await issueSession(identity, {
    accessToken: "stored-access",
    expiresAt: Date.now() + accessTokenLeftMs,
    refreshToken: "refresh",
    refreshExpiresAt: Date.now() + 3_600_000,
  });
}

beforeEach(() => {
  jar.clear();
  upstreamCalls = 0;
  process.env.AGORA_API_URL = "http://core.test";
  // Any call to Core, a refresh included, is counted and refused.
  globalThis.fetch = async () => {
    upstreamCalls += 1;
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
