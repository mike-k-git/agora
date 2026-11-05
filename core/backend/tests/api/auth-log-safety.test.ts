import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { test } from "node:test";

import type { FastifyInstance } from "fastify";

import { buildApp, type BuildAppOptions } from "../../src/app";
import { ApplicationError } from "../../src/errors/application-error";
import { getSafeErrorMetadata, safeRequestLogger } from "../../src/middleware/log-safety";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import type { AuthService } from "../../src/modules/auth/service";

// Synthetic sentinels only. Inspect complete JSON log lines (including nested
// fields/free text), not just a chosen redacted field. Never dump captured logs
// in assertion output; failures identify the sentinel's label, not its value.
const secrets = {
  password: "SYNTHETIC-password-log-probe-93",
  newPassword: "SYNTHETIC-new-password-log-probe-94",
  verificationToken: "SYNTHETIC-verification-token-log-probe-95",
  resetToken: "SYNTHETIC-reset-token-log-probe-96",
  authorization: "SYNTHETIC-bearer-log-probe-97",
  cookie: "SYNTHETIC-session-cookie-log-probe-98",
  email: "synthetic-log-probe-99@example.test",
  mailBody: "SYNTHETIC-mail-body-log-probe-100",
  providerPayload: "SYNTHETIC-provider-payload-log-probe-101",
};

const sensitiveHeaders = {
  authorization: `Bearer ${secrets.authorization}`,
  cookie: `session=${secrets.cookie}`,
  "x-request-id": "auth-log-safety-123",
};

function assertAbsent(text: string, values: Record<string, string> = secrets) {
  for (const [label, value] of Object.entries(values)) {
    assert.ok(value.length > 0);
    const representations = new Set([
      value,
      encodeURIComponent(value),
      JSON.stringify(value).slice(1, -1),
    ]);
    for (const representation of representations) {
      assert.equal(text.includes(representation), false, `Sensitive ${label} reached captured output`);
    }
  }
}

type LogRecord = Record<string, unknown>;

async function withLoggedApp(
  overrides: Partial<AuthService>,
  operation: (app: FastifyInstance) => Promise<void>,
): Promise<{ text: string; records: LogRecord[] }> {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback): void {
      chunks.push(String(chunk));
      callback();
    },
  });
  const unavailable = new Proxy({}, {
    get() { return async () => { throw new Error("Unexpected dependency call in log-safety test"); }; },
  });
  const app = buildApp({
    auth: new Proxy(overrides, {
      get(target, property, receiver) {
        return Reflect.get(target, property, receiver) ?? Reflect.get(unavailable, property);
      },
    }) as AuthService,
    database: unavailable as BuildAppOptions["database"],
    organizations: unavailable as BuildAppOptions["organizations"],
    invitations: unavailable as BuildAppOptions["invitations"],
    memberships: unavailable as BuildAppOptions["memberships"],
    organizationRequests: unavailable as BuildAppOptions["organizationRequests"],
    logger: { level: "info", stream },
  });
  // Overrides are the only expected dependency calls in these tests.
  await app.ready();
  try { await operation(app); } finally { await app.close(); }
  const text = chunks.join("");
  assert.ok(text.length > 0, "Logging must be enabled, not bypassed to make privacy checks pass");
  const records = text.trim().split("\n").map((line) => JSON.parse(line) as LogRecord);
  assert.ok(records.some((record) => record.msg === "incoming request"));
  assert.ok(records.some((record) => record.msg === "request completed"));
  assert.ok(records.some((record) => record.reqId === sensitiveHeaders["x-request-id"]));
  return { text, records };
}

function providerFailure(): Error {
  return Object.assign(new Error(
    `${secrets.password} ${secrets.email} ${secrets.mailBody}`,
    { cause: new Error(`${secrets.resetToken} ${secrets.providerPayload}`) },
  ), {
    code: "ECONNREFUSED",
    response: { body: secrets.providerPayload, headers: sensitiveHeaders },
    request: { token: secrets.verificationToken, newPassword: secrets.newPassword },
  });
}

test("auth logging: malformed JSON and invalid request IDs do not leak body, headers or parser context", async () => {
  const capture = await withLoggedApp({}, async (app) => {
    const response = await app.inject({
      method: "POST", url: "/auth/login",
      headers: { ...sensitiveHeaders, "content-type": "application/json" },
      payload: `${JSON.stringify({ email: secrets.email, password: secrets.password, nested: secrets })},`,
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json(), { detail: "The request contains invalid input." });
    assertAbsent(response.body);
    const invalidIdResponse = await app.inject({
      method: "POST", url: "/auth/login",
      headers: { ...sensitiveHeaders, "x-request-id": secrets.email },
      payload: { email: secrets.email, password: secrets.password, token: secrets.resetToken },
    });
    assert.equal(invalidIdResponse.statusCode, 400);
    assert.notEqual(invalidIdResponse.headers["x-request-id"], secrets.email);
  });
  assertAbsent(capture.text);
});

test("auth logging: schema validation rejects secret-bearing extra/nested fields without logging their values", async () => {
  const capture = await withLoggedApp({}, async (app) => {
    for (const [url, payload] of [
      ["/auth/login", { email: secrets.email, password: secrets.password, nested: secrets }],
      ["/auth/register", { email: secrets.email, password: secrets.password, newPassword: secrets.newPassword }],
      ["/auth/refresh", { refreshToken: secrets.resetToken }],
      ["/auth/logout", { refreshToken: { ...secrets } }],
      ["/auth/account-erasure", { password: secrets.password, token: secrets.verificationToken }],
    ] as const) {
      const response = await app.inject({ method: "POST", url, headers: sensitiveHeaders, payload });
      assert.equal(response.statusCode, 400);
      assert.deepEqual(response.json(), { detail: "The request contains invalid input." });
      assertAbsent(response.body);
    }
  });
  assertAbsent(capture.text);
});

test("auth logging: expected login refusal does not log credentials or its sensitive nested cause", async () => {
  const capture = await withLoggedApp({
    async login() {
      throw new ApplicationError({ statusCode: 401, detail: "Email or password is incorrect.", cause: providerFailure() });
    },
  }, async (app) => {
    const response = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(response.statusCode, 401);
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
  assert.equal(capture.records.filter((record) => Number(record.level) >= 50).length, 0);
});

test("auth logging: invalid bearer/cookie material and verifier errors stay out of logs and responses", async () => {
  const capture = await withLoggedApp({ async verifyAccessToken() { throw providerFailure(); } }, async (app) => {
    const response = await app.inject({ method: "GET", url: "/auth/me", headers: sensitiveHeaders });
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { detail: "Not authenticated." });
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
});

test("auth logging: unexpected service failure retains safe error diagnostics without message/stack/provider dumps", async () => {
  const capture = await withLoggedApp({ async login() { throw providerFailure(); } }, async (app) => {
    const response = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.json(), { detail: "An unexpected error occurred." });
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
  const failures = capture.records.filter((record) => record.msg === "Request failed");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].errorType, "Error");
  assert.equal(failures[0].errorCode, "ECONNREFUSED");
  assert.equal(failures[0].requestId, sensitiveHeaders["x-request-id"]);
});

test("auth logging: safe 503 wrapper does not serialize sensitive provider cause or mail payload", async () => {
  const capture = await withLoggedApp({
    async login() { throw new ApplicationError({ statusCode: 503, detail: "The request could not be completed. Please retry.", cause: providerFailure() }); },
  }, async (app) => {
    const response = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(response.statusCode, 503);
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
  assert.equal(capture.records.filter((record) => record.errorCode === "ECONNREFUSED").length, 1);
});

test("auth logging: non-Error thrown payload is not copied into the error log", async () => {
  const capture = await withLoggedApp({ async login() { throw { ...secrets }; } }, async (app) => {
    const response = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(response.statusCode, 500);
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
  assert.equal(capture.records.filter((record) => record.errorType === "object").length, 1);
});

test("auth logging: successful token/account responses do not log response credentials or personal data", async () => {
  const refresh = createRefreshCredentialService().generate();
  const userId = randomUUID();
  const accessToken = "SYNTHETIC-success-access-token-102";
  const name = "SYNTHETIC-account-name-103";
  const capture = await withLoggedApp({
    async login() { return { accessToken, refreshToken: refresh.token, refreshExpiresAt: new Date("2026-12-01T00:00:00Z") }; },
    async verifyAccessToken() { return userId; },
    async getCurrentUser() { return { id: userId, email: secrets.email, name, firstName: name, lastName: null, organizations: [] }; },
  }, async (app) => {
    const login = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(login.statusCode, 200);
    assert.equal(login.json().accessToken, accessToken);
    const me = await app.inject({ method: "GET", url: "/auth/me", headers: sensitiveHeaders });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().email, secrets.email);
  });
  assertAbsent(capture.text, { ...secrets, accessToken, refreshToken: refresh.token, refreshHash: refresh.tokenHash, userId, name });
});

// Regression cases assert exclusion; never rewrite them to expect emission.
test("auth logging: rejected query credentials must not be copied into automatic request logs", async () => {
  const capture = await withLoggedApp({}, async (app) => {
    const response = await app.inject({
      method: "POST",
      url: `/auth/password-reset/request?token=${secrets.resetToken}&email=${encodeURIComponent(secrets.email)}`,
      headers: sensitiveHeaders,
      payload: { email: secrets.email },
    });
    // Not a new route: secrets on a rejected/nonexistent endpoint still require
    // source-side protection. This does not activate #218 or test its contract.
    assert.equal(response.statusCode, 404);
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
});

test("auth logging: arbitrary service error name/code cannot become an unredacted secret channel", async () => {
  const capture = await withLoggedApp({
    async login() { throw Object.assign(providerFailure(), { name: secrets.password, code: secrets.providerPayload }); },
  }, async (app) => {
    const response = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(response.statusCode, 500);
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
  const failure = capture.records.find((record) => record.msg === "Request failed");
  assert.equal(failure?.errorType, "Error");
  assert.equal(failure?.errorCode, undefined);
});

test("auth logging: registered path params, unknown paths, encoded queries and Host headers are never request diagnostics", async () => {
  const capture = await withLoggedApp({}, async (app) => {
    for (const url of [
      `/organizations/${secrets.resetToken}`,
      `/missing/${secrets.verificationToken}/${encodeURIComponent(secrets.email)}`,
      `/auth/login?opaque=${encodeURIComponent(secrets.email)}&value=${encodeURIComponent(secrets.resetToken)}`,
    ]) {
      const response = await app.inject({
        method: "GET", url,
        headers: { ...sensitiveHeaders, host: secrets.email, "x-forwarded-host": secrets.providerPayload },
      });
      assert.ok(response.statusCode >= 400);
      assertAbsent(response.body);
    }
  });
  assertAbsent(capture.text);
  const requests = capture.records.filter((record) => record.msg === "incoming request");
  assert.equal(requests.length, 3);
  assert.ok(requests.some((record) => JSON.stringify(record.req).includes("/organizations/:organizationId")));
  for (const record of requests) {
    const request = record.req as Record<string, unknown>;
    assert.deepEqual(Object.keys(request).sort(), ["method", "route"]);
    assert.equal(request.method, "GET");
  }
  const completions = capture.records.filter((record) => record.msg === "request completed");
  assert.equal(completions.length, 3);
  assert.ok(completions.every((record) => typeof record.responseTime === "number"));
});

test("auth logging: wrapped failures retain only approved error metadata", async () => {
  const capture = await withLoggedApp({
    async login() {
      throw new ApplicationError({
        statusCode: 503, detail: "The request could not be completed. Please retry.",
        cause: Object.assign(providerFailure(), { name: secrets.newPassword, code: secrets.resetToken }),
      });
    },
  }, async (app) => {
    const response = await app.inject({ method: "POST", url: "/auth/login", headers: sensitiveHeaders, payload: { email: secrets.email, password: secrets.password } });
    assert.equal(response.statusCode, 503);
    assertAbsent(response.body);
  });
  assertAbsent(capture.text);
  const failure = capture.records.find((record) => Number(record.level) >= 50);
  assert.equal(failure?.errorType, "Error");
  assert.equal(failure?.errorCode, undefined);
});

test("auth logging: metadata vocabulary is exact, skips getters and preserves known diagnostics", () => {
  assert.deepEqual(getSafeErrorMetadata(new TypeError(secrets.password)), { errorType: "TypeError" });
  assert.deepEqual(getSafeErrorMetadata(Object.assign(new Error(secrets.password), {
    name: "PrismaClientKnownRequestError", code: "P2002",
  })), { errorType: "PrismaClientKnownRequestError", errorCode: "P2002" });
  for (const code of [secrets.resetToken, "P9999", "23505-extra", 23505, { toString() { throw new Error("Must not coerce"); } }]) {
    assert.deepEqual(getSafeErrorMetadata(Object.assign(new Error(), { code })), { errorType: "Error" });
  }
  const error = new Error(secrets.password);
  for (const field of ["name", "code"]) {
    Object.defineProperty(error, field, { get() { throw new Error("Must not invoke metadata getter"); } });
  }
  assert.deepEqual(getSafeErrorMetadata(error), { errorType: "Error" });
});

test("auth logging: request serializer cannot be replaced accidentally by injected logger options", () => {
  const unsafe = () => ({ body: secrets });
  const options = safeRequestLogger({ level: "debug", serializers: { req: unsafe } });
  assert.equal(typeof options, "object");
  if (typeof options !== "object" || options === null) throw new Error("Expected logger options");
  assert.notEqual(options.serializers?.req, unsafe);
  assert.equal(options.level, "debug");
  assert.equal(safeRequestLogger(false), false);
});


test("profile logging: edits and persistence failures expose no personal input or provider cause", async () => {
  const userId = randomUUID();
  const firstName = "SYNTHETIC-private-profile-first";
  const lastName = "SYNTHETIC-private-profile-last";
  const current = { id: userId, email: secrets.email, firstName, lastName, name: `${firstName} ${lastName}`, organizations: [] };
  for (const status of [200, 400, 401, 503, 500]) {
    const capture = await withLoggedApp({
      async verifyAccessToken() { return userId; },
      async getCurrentUser() { return current; },
      async updateCurrentUser(actor, patch) {
        assert.equal(actor, userId);
        assert.deepEqual(patch, { firstName, lastName });
        if (status === 401) return null;
        if (status === 503) throw new ApplicationError({ statusCode: 503, detail: "The request could not be completed. Please retry.", cause: providerFailure() });
        if (status === 500) throw providerFailure();
        return current;
      },
    }, async app => {
      const response = await app.inject({ method: "PATCH", url: "/auth/me", headers: sensitiveHeaders, payload: status === 400 ? { firstName, lastName, email: secrets.email } : { firstName, lastName } });
      assert.equal(response.statusCode, status);
      assert.equal(response.headers["cache-control"], "no-store");
      if (status !== 200) assertAbsent(response.body, { ...secrets, firstName, lastName, userId });
      if (status === 401) assert.match(String(response.headers["www-authenticate"]), /invalid_token/u);
    });
    assertAbsent(capture.text, { ...secrets, firstName, lastName, userId });
  }
});
