import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { buildApp, type BuildAppOptions } from "../../src/app";
import { parseEnvironment } from "../../src/config/environment";
import type { PrismaClient } from "../../src/generated/prisma/client";
import type { AuthService } from "../../src/modules/auth/service";
import { createVotingApplication } from "../../src/modules/motions/voting-application";
import { votingKeys, votingProfile } from "../helpers/voting-profile";

const keys = votingKeys(), actor = randomUUID(), motion = randomUUID(), unit = randomUUID();
const headers = { authorization: "Bearer synthetic" };
const routes = [`/motions/${motion}/result`, `/motions/${motion}/receipt-units`, `/motions/${motion}/receipt/${unit}`];
const options = () => ({ enabled: true, profileJson: JSON.stringify(votingProfile()), rpcUrl: "http://rpc.invalid/?key=synthetic-private-marker",
  vmsUrl: "http://vms.invalid/", serviceKeyBase64: keys.serviceKeyBase64, userKeyBase64: keys.userKeyBase64,
  lifecycleTimeouts: { lockTimeoutMs: 100, statementTimeoutMs: 200 } });
const environment = { DATABASE_URL: "postgresql://synthetic@127.0.0.1/unreachable",
  CORE_ACCESS_TOKEN_SECRET: "EzCXptP8M7Mw+Ae8pXXy4hpxsWsYmguKjhNOq6ELKkg=" };
function fakePrisma(calls: string[]) {
  const proxy = (path: string): unknown => new Proxy(() => {}, {
    get(_target, key) { return key === "then" ? undefined : proxy(`${path}.${String(key)}`); },
    apply() { calls.push(path); return Promise.reject(new Error("synthetic-private-marker")); },
  });
  return proxy("prisma") as PrismaClient;
}
function appFixture() {
  const unused = new Proxy({}, { get() { return () => { throw new Error("Unexpected service call"); }; } });
  const auth = { async verifyAccessToken() { return actor; }, async getCurrentUser() { return { id: actor }; } } as unknown as AuthService;
  const app = buildApp({ auth, organizations: unused, invitations: unused, memberships: unused,
    organizationRequests: unused, database: { async ping() {} }, documentationEnabled: true, logger: false } as BuildAppOptions);
  return { app, auth };
}

test("voting defaults off; profile, RPC and both signing roles are mandatory only on explicit enablement", () => {
  assert.equal(parseEnvironment(environment).CORE_VOTING_ENABLED, false);
  for (const field of ["CORE_VOTING_PROFILE_JSON", "CORE_VOTING_RPC_URL", "VMS_URL", "VMS_SERVICE_PRIVATE_KEY_BASE64", "VMS_USER_PRIVATE_KEY_BASE64"]) {
    const full: Record<string, string> = { ...environment, CORE_VOTING_ENABLED: "true", CORE_VOTING_PROFILE_JSON: "{}",
      CORE_VOTING_RPC_URL: "http://rpc.invalid/", VMS_URL: "http://vms.invalid/",
      VMS_SERVICE_PRIVATE_KEY_BASE64: "synthetic-private-marker", VMS_USER_PRIVATE_KEY_BASE64: "synthetic-private-marker" };
    delete full[field];
    assert.throws(() => parseEnvironment(full), (error: unknown) => error instanceof Error && error.message.includes(field) && !error.message.includes("synthetic-private-marker"));
  }
  assert.throws(() => parseEnvironment({ ...environment, CORE_VOTING_ENABLED: "yes" }));
});

test("disabled composition ignores unused configuration and exposes no voting HTTP or OpenAPI routes", async () => {
  const { app, auth } = appFixture(), calls: string[] = [];
  const owner = createVotingApplication(app, auth, fakePrisma(calls), { ...options(), enabled: false, profileJson: "not JSON", userKeyBase64: "bad" });
  assert.equal(owner, undefined);
  try {
    for (const url of routes) assert.equal((await app.inject({ url, headers })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: `/motions/${motion}/ballots`, headers, payload: { unitId: unit, choice: "yes" } })).statusCode, 404);
    const schema = (await app.inject({ url: "/documentation/json" })).json();
    assert.equal(schema.paths["/motions/{motionId}/ballots"], undefined);
    assert.equal(schema.paths["/motions/{motionId}/result"], undefined);
    assert.deepEqual(calls, []);
  } finally { await app.close(); }
});

test("explicit composition registers both accepted adapters but admits no work before start or after stop", async () => {
  const { app, auth } = appFixture(), calls: string[] = [];
  const owner = createVotingApplication(app, auth, fakePrisma(calls), options())!;
  assert.ok(Object.isFrozen(owner)); assert.deepEqual(Object.keys(owner).sort(), ["drain", "start", "stop"]);
  try {
    for (const url of routes) {
      assert.equal((await app.inject({ url })).statusCode, 401);
      const response = await app.inject({ url, headers });
      assert.equal(response.statusCode, 503);
      assert.equal(response.headers["cache-control"], "private, no-store");
    }
    const schema = (await app.inject({ url: "/documentation/json" })).json();
    for (const path of ["/motions/{motionId}/ballots", "/motions/{motionId}/result", "/motions/{motionId}/receipt-units", "/motions/{motionId}/receipt/{unitId}"]) assert.ok(schema.paths[path]);
    assert.deepEqual(calls, []);
    assert.equal(await owner.stop(), "drained");
    assert.equal(await owner.drain(), "settled");
    owner.start();
    assert.equal((await app.inject({ method: "POST", url: `/motions/${motion}/ballots`, headers, payload: { unitId: unit, choice: "yes" } })).statusCode, 503);
    assert.deepEqual(calls, []);
  } finally { await owner.drain(); await app.close(); }
});

for (const variant of [
  { profileJson: "synthetic-private-marker" }, { serviceKeyBase64: "synthetic-private-marker" },
  { userKeyBase64: "synthetic-private-marker" }, { userKeyBase64: keys.serviceKeyBase64 },
  { rpcUrl: "file:///synthetic-private-marker" }, { vmsUrl: "http://user:synthetic-private-marker@vms.invalid" },
  { profileJson: JSON.stringify({ ...votingProfile(), services: {} }) },
  { profileJson: JSON.stringify({ ...votingProfile(), chain: { ...votingProfile().chain, fujiAcknowledgementsFinalized: true } }) },
  { profileJson: JSON.stringify({ ...votingProfile(), delivery: { ...votingProfile().delivery, openLeaseSeconds: 1 } }) },
]) {
  test(`enabled composition fails closed for invalid/private configuration ${Object.keys(variant)[0]}`, async () => {
    const { app, auth } = appFixture(), calls: string[] = [];
    try {
      assert.throws(() => createVotingApplication(app, auth, fakePrisma(calls), { ...options(), ...variant }), { message: "Invalid Core voting configuration" });
      assert.equal((await app.inject({ url: routes[0], headers })).statusCode, 404);
      assert.deepEqual(calls, []);
    } finally { await app.close(); }
  });
}

test("one application scheduler invokes all five real children once; repeated starts and stop cannot restart it", async () => {
  const { app, auth } = appFixture(), calls: string[] = [];
  const owner = createVotingApplication(app, auth, fakePrisma(calls), options())!;
  let timers = 0;
  const original = globalThis.setInterval;
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => { timers++; return original(...args); }) as typeof setInterval;
  try { owner.start(); owner.start(); } finally { globalThis.setInterval = original; }
  try {
    for (let i = 0; i < 100 && calls.length < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(timers, 1);
    assert.equal(calls.length, 5, "each real enabled child must reach its repository");
    assert.equal(await owner.drain(), "settled");
    owner.start();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 5);
  } finally { await owner.drain(); await app.close(); }
});
