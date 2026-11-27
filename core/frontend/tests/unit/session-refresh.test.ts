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
  name: "Old Name",
  email: "owner@example.test",
  panel: "resident",
  activeOrgId: null,
  activeUnitId: null,
  memberships: [],
};

const core = (name: string) => ({
  id: identity.userId,
  email: identity.email,
  firstName: null,
  lastName: null,
  name,
  organizations: [],
});

const realFetch = globalThis.fetch;

function coreAnswers(body: unknown) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
}

async function signIn() {
  const { issueSession } = await import("@/lib/auth/session");
  const inAnHour = Date.now() + 3_600_000;
  await issueSession(identity, {
    accessToken: "access",
    expiresAt: inAnHour,
    refreshToken: "refresh",
    refreshExpiresAt: inAnHour,
  });
}

beforeEach(() => {
  jar.clear();
  process.env.AGORA_API_URL = "http://core.test";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.AGORA_API_URL;
});

describe("refreshAccess on Core", () => {
  test("a name changed in Core is a change, and it reaches the session", async () => {
    const { refreshAccess } = await import("@/lib/auth/actions");
    const { getSession } = await import("@/lib/auth/session");
    await signIn();
    coreAnswers(core("New Name"));

    assert.deepEqual(await refreshAccess(), { ok: true, changed: true, scopeChanged: false });
    assert.equal((await getSession())?.name, "New Name");
  });

  test("a membership added in Core changes the scope, not only the session", async () => {
    const { refreshAccess } = await import("@/lib/auth/actions");
    await signIn();
    coreAnswers({
      ...core("Old Name"),
      organizations: [
        {
          organizationId: "22222222-2222-4222-8222-222222222222",
          organizationName: "Sonnenhof 12",
          organizationAddress: "Sonnenhof 12",
          isAdmin: false,
          memberships: [
            {
              membershipId: "33333333-3333-4333-8333-333333333333",
              unitRole: "OWNER",
              unit: "1A",
              unitId: "44444444-4444-4444-8444-444444444444",
            },
          ],
        },
      ],
    });

    const result = await refreshAccess();
    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
    assert.equal(result.scopeChanged, true);
  });

  test("the same name is no change, so no new cookie is issued", async () => {
    const { refreshAccess } = await import("@/lib/auth/actions");
    await signIn();
    const cookie = jar.get("session");
    coreAnswers(core("Old Name"));

    assert.deepEqual(await refreshAccess(), { ok: true, changed: false, scopeChanged: false });
    assert.equal(jar.get("session"), cookie);
  });
});

describe("/api/settings", () => {
  for (const [method, send] of [
    ["GET", async () => (await import("@/app/api/settings/route")).GET()],
    [
      "PATCH",
      async () =>
        (await import("@/app/api/settings/route")).PATCH(
          new Request("http://app.test/api/settings", {
            method: "PATCH",
            body: JSON.stringify({ firstName: "Ada" }),
          }),
        ),
    ],
  ] as [string, () => Promise<Response>][]) {
    test(`${method} is never stored, signed in or not`, async () => {
      const signedOut = await send();
      assert.equal(signedOut.status, 401);
      assert.equal(signedOut.headers.get("Cache-Control"), "no-store");

      await signIn();
      coreAnswers(core("Old Name"));
      const signedIn = await send();
      assert.equal(signedIn.status, 200);
      assert.equal(signedIn.headers.get("Cache-Control"), "no-store");
    });
  }
});
