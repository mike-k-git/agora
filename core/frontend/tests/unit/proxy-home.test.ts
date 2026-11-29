import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import type { NextRequest } from "next/server";

import type { AuthIdentity } from "@/lib/api/types";
import { issueSession, SESSION_COOKIE } from "@/lib/auth/session";
import { proxy } from "@/proxy";

const jar = new Map<string, string>();
(globalThis as { testCookies?: Map<string, string> }).testCookies = jar;

const ORG = "22222222-2222-4222-8222-222222222222";

const withBuilding: AuthIdentity = {
  userId: "11111111-1111-4111-8111-111111111111",
  name: null,
  email: "admin@example.test",
  panel: "admin",
  activeOrgId: ORG,
  activeUnitId: null,
  memberships: [{ orgId: ORG, orgName: "Sonnenhof 12", orgAddress: null, isAdmin: true, units: [] }],
};

const withoutBuilding: AuthIdentity = {
  ...withBuilding,
  panel: "resident",
  activeOrgId: null,
  memberships: [],
};

async function cookieFor(identity: AuthIdentity): Promise<string> {
  await issueSession(identity, {
    accessToken: "access",
    expiresAt: Date.now() + 900_000,
    refreshToken: "r".repeat(43),
    refreshExpiresAt: Date.now() + 86_400_000,
  });
  return jar.get(SESSION_COOKIE)!;
}

/** What the proxy reads of a request for `/`: the path, the method and one cookie. */
function home(cookie?: string): NextRequest {
  const url = new URL("https://agora.test/");
  return {
    url: url.href,
    method: "GET",
    nextUrl: url,
    headers: new Headers(),
    cookies: { get: (name: string) => (name === SESSION_COOKIE && cookie ? { value: cookie } : undefined) },
  } as unknown as NextRequest;
}

beforeEach(() => jar.clear());

describe("the landing page", () => {
  test("is shown to a visitor without a session", async () => {
    const response = await proxy(home());
    assert.equal(response.headers.get("location"), null);
  });

  test("sends someone signed in to their dashboard", async () => {
    const response = await proxy(home(await cookieFor(withBuilding)));
    assert.equal(new URL(response.headers.get("location")!).pathname, "/dashboard");
  });

  test("sends someone signed in without a building to the welcome page", async () => {
    const response = await proxy(home(await cookieFor(withoutBuilding)));
    assert.equal(new URL(response.headers.get("location")!).pathname, "/welcome");
  });
});
