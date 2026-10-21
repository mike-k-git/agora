import { test } from "node:test";
import assert from "node:assert/strict";

import {
  coreClaimInvite,
  coreLogin,
  coreLogout,
  coreMe,
  coreRefresh,
  coreRegister,
} from "@/lib/auth/core-client";
import {
  clearSessionCookie,
  getSession,
  getUpstreamCredential,
  peekRefreshToken,
  touchSession,
} from "@/lib/auth/session";
import { getSessionSecret, sessionIdleSeconds } from "@/lib/auth/secret";

test("Core auth client surfaces an unavailable backend for every auth operation", async () => {
  const previousUrl = process.env.AGORA_API_URL;
  delete process.env.AGORA_API_URL;

  try {
    await Promise.all([
      assert.rejects(coreLogin("person@example.test", "password")),
      assert.rejects(coreRefresh("refresh")),
      assert.rejects(coreLogout("refresh")),
      assert.rejects(coreMe("access")),
      assert.rejects(coreClaimInvite("access", "invite")),
      assert.rejects(coreRegister("person@example.test", "password")),
    ]);
  } finally {
    if (previousUrl === undefined) delete process.env.AGORA_API_URL;
    else process.env.AGORA_API_URL = previousUrl;
  }
});

test("session plumbing handles an absent cookie and validates settings", async () => {
  const previousIdle = process.env.AGORA_SESSION_IDLE_MINUTES;
  const previousSecret = process.env.JWT_SECRET;
  delete process.env.AGORA_SESSION_IDLE_MINUTES;
  delete process.env.JWT_SECRET;

  try {
    assert.equal(sessionIdleSeconds(), 3600);
    assert.ok(getSessionSecret().length > 0);
    assert.equal(await getSession(), null);
    assert.equal(await getUpstreamCredential(), null);
    assert.equal(await peekRefreshToken(), null);
    await touchSession();
    await clearSessionCookie();
  } finally {
    if (previousIdle === undefined) delete process.env.AGORA_SESSION_IDLE_MINUTES;
    else process.env.AGORA_SESSION_IDLE_MINUTES = previousIdle;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
