// Step 1 — Accounts (epic #185). Level B checks of cases 1.x in tests/CASES.md;
// each starts from an empty database plus the records it names.
import assert from "node:assert/strict";

import { PASSWORD, SITE, check, core, email, http, login } from "../lib.mjs";

const user = { users: { user: { email: email("user") } } };

check("1.1", {}, async () => {
  const reply = await core("POST", "/auth/register", {
    body: { email: `  ${email("new").toUpperCase()} `, password: PASSWORD },
  });
  assert.equal(reply.status, 201, reply.text);
  assert.equal(reply.body.email, email("new"));
  assert.match(reply.body.id, /^[0-9a-f-]{36}$/);
});

check("1.2", user, async ({ users }) => {
  const reply = await core("POST", "/auth/register", { body: { email: users.user.email, password: PASSWORD } });
  assert.equal(reply.status, 409, reply.text);
});

check("1.3", {}, async () => {
  const reply = await core("POST", "/auth/register", { body: { email: email("short"), password: "1234567" } });
  assert.equal(reply.status, 400, reply.text);
});

check("1.4", user, async ({ users }) => {
  const reply = await core("POST", "/auth/login", { body: { email: users.user.email, password: PASSWORD } });
  assert.equal(reply.status, 200, reply.text);
  assert.equal(reply.body.tokenType, "Bearer");
  assert.equal(reply.body.expiresIn, 900);
  assert.ok(reply.body.accessToken && reply.body.refreshToken, reply.text);
  assert.equal(reply.headers.get("cache-control"), "no-store");
});

check("1.5", user, async ({ users }) => {
  const wrong = await core("POST", "/auth/login", { body: { email: users.user.email, password: "not-the-password" } });
  const unknown = await core("POST", "/auth/login", { body: { email: email("nobody"), password: PASSWORD } });
  assert.equal(wrong.status, 401, wrong.text);
  assert.equal(unknown.status, 401, unknown.text);
  assert.deepEqual(wrong.body, unknown.body);
});

check("1.6", user, async ({ users }) => {
  const reply = await core("GET", "/auth/me", { token: users.user.token });
  assert.equal(reply.status, 200, reply.text);
  assert.equal(reply.body.id, users.user.id);
  assert.equal(reply.body.email, users.user.email);
  assert.deepEqual(reply.body.organizations, []);
});

check("1.7", user, async ({ users }) => {
  const tokens = await login(users.user.email, PASSWORD);
  const first = await core("POST", "/auth/refresh", { body: { refreshToken: tokens.refreshToken } });
  assert.equal(first.status, 200, first.text);
  const replay = await core("POST", "/auth/refresh", { body: { refreshToken: tokens.refreshToken } });
  assert.equal(replay.status, 401, replay.text);
  const successor = await core("POST", "/auth/refresh", { body: { refreshToken: first.body.refreshToken } });
  assert.equal(successor.status, 401, `the replay should have revoked the successor too: ${successor.text}`);
});

check("1.8", user, async ({ users }) => {
  const tokens = await login(users.user.email, PASSWORD);
  const out = await core("POST", "/auth/logout", { body: { refreshToken: tokens.refreshToken } });
  assert.equal(out.status, 204, out.text);
  const again = await core("POST", "/auth/refresh", { body: { refreshToken: tokens.refreshToken } });
  assert.equal(again.status, 401, again.text);
});

check(
  "1.9",
  user,
  async ({ users }) => {
    const read = await core("GET", "/settings", { token: users.user.token });
    assert.equal(read.status, 200, read.text);
  },
);

check(
  "1.10",
  {},
  async () => {
    for (const path of ["/privacy", "/terms"]) {
      const reply = await http(SITE, "GET", path);
      assert.equal(reply.status, 200, `${path} answered ${reply.status}`);
    }
  },
);
