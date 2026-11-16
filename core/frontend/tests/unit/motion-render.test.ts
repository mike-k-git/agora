import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import type { AuthIdentity } from "@/lib/api/types";
import { readMotionForRender } from "@/lib/api/motion-render";
import { issueSession } from "@/lib/auth/session";
import type { CoreMotion } from "@/lib/schemas/motion-draft";

/** A signed-in request: the cookie jar `tests/support/next-headers.mjs` reads. */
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

const motion: CoreMotion = {
  id: "22222222-2222-4222-8222-222222222222",
  organizationId: "33333333-3333-4333-8333-333333333333",
  title: "Bike rack",
  description: "Install a rack.",
  status: "OPEN",
  voteType: "OWNER_VOTING",
  quorumThreshold: "0.5000",
  passingThreshold: "0.5000",
  opensAt: "2026-12-01T10:00:00.000Z",
  closesAt: "2026-12-01T10:30:00.000Z",
  createdAt: "2026-11-03T08:00:00.000Z",
  updatedAt: "2026-11-03T08:00:00.000Z",
  publishedAt: "2026-11-03T08:00:00.000Z",
};

const realFetch = globalThis.fetch;
let sent: { path: string; authorization: string | null }[] = [];

function coreAnswers(status: number, body: unknown) {
  globalThis.fetch = async (input, init) => {
    sent.push({
      path: new URL(String(input)).pathname,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify(body), { status });
  };
}

/** Signs in with an access token that stays good for `msLeft`. */
async function signIn(msLeft: number) {
  await issueSession(identity, {
    accessToken: "live-access",
    expiresAt: Date.now() + msLeft,
    refreshToken: "refresh",
    refreshExpiresAt: Date.now() + 86_400_000,
  });
}

beforeEach(() => {
  jar.clear();
  sent = [];
  process.env.AGORA_API_URL = "http://core.test";
  delete process.env.USE_MOCK_DATA;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.AGORA_API_URL;
});

describe("a motion read for the first HTML", () => {
  test("is read with the stored token, in the shape the screen reads", async () => {
    await signIn(10 * 60_000);
    coreAnswers(200, motion);

    const view = await readMotionForRender(motion.id);

    assert.equal(view?.title, "Bike rack");
    assert.equal(view?.status, "OPEN");
    assert.deepEqual(sent, [
      { path: `/motions/${motion.id}`, authorization: "Bearer live-access" },
    ]);
  });

  test("is skipped when the token is too close to expiry, and nothing is refreshed", async () => {
    // A refresh here would spend the credential, and a render cannot store its successor.
    await signIn(30_000);
    coreAnswers(200, motion);

    assert.equal(await readMotionForRender(motion.id), null);
    assert.deepEqual(sent, []);
  });

  test("is skipped without a session", async () => {
    coreAnswers(200, motion);

    assert.equal(await readMotionForRender(motion.id), null);
    assert.deepEqual(sent, []);
  });

  test("leaves a refusal to the browser, which shows its own error state", async () => {
    await signIn(10 * 60_000);
    coreAnswers(404, { detail: "Motion not found" });

    assert.equal(await readMotionForRender(motion.id), null);
  });

  test("leaves an answer that does not match the contract to the browser too", async () => {
    await signIn(10 * 60_000);
    coreAnswers(200, { id: motion.id });

    assert.equal(await readMotionForRender(motion.id), null);
  });
});
