import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import type { AuthService } from "../../src/modules/auth/service";
import type { BallotActionResult } from "../../src/modules/motions/ballot-action";
import { motionBallotRoutes } from "../../src/modules/motions/ballot-routes";
import type { MotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";

const userId = randomUUID(), motionId = randomUUID(), unitId = randomUUID();
const path = `/motions/${motionId}/ballots`;
const receipt = { motion_id: motionId, unit_id: unitId, choice: "yes" as const, salt: "ab".repeat(32), leaf_hash: "cd".repeat(32) };
async function fixture(run: (f: { app: ReturnType<typeof buildMotionCatalogTestApp>; headers: { authorization: string }; calls: unknown[]; logs: () => string }) => Promise<void>,
  options: { registered?: boolean; act?: (input: unknown) => Promise<BallotActionResult> } = {}) {
  const tokens = createAccessTokenService(randomBytes(32)), calls: unknown[] = [], logs: string[] = [];
  const unused = async (): Promise<never> => { throw new Error("Unexpected unrelated operation"); };
  const auth: AuthService = {
    async updateCurrentUser() { throw new Error("Not used by this test"); }, register: unused, login: unused, refresh: unused, logout: unused, eraseAccount: unused,
    verifyAccessToken: tokens.verify, async getCurrentUser(id) { return id === userId ? { id, name: null, firstName: null, lastName: null, email: "synthetic@example.test", organizations: [] } : null; } };
  const stream = new Writable({ write(chunk, _encoding, done) { logs.push(String(chunk)); done(); } });
  const app = buildMotionCatalogTestApp(auth, {} as MotionCatalogRepository, { registered: false, logger: { level: "info", stream } });
  if (options.registered ?? true) app.register(motionBallotRoutes, { auth, ballots: { async act(input) {
    calls.push(input); return options.act ? options.act(input) : { kind: "success", operation: "cast", status: 201, receipt };
  } } });
  try { await run({ app, headers: { authorization: `Bearer ${await tokens.issue(userId)}` }, calls, logs: () => logs.join("") }); }
  finally { await app.close(); }
}
function privateResponse(response: { headers: Record<string, unknown> }) {
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert.equal(response.headers.vary, "Authorization");
}

test("candidate ballot routes: authenticated identity and exact private receipt projection", async () => {
  await fixture(async ({ app, headers, calls, logs }) => {
    const r = await app.inject({ method: "POST", url: path, headers, payload: { unitId: unitId.toUpperCase(), choice: "yes" } });
    assert.equal(r.statusCode, 201); assert.deepEqual(r.json(), receipt); privateResponse(r);
    assert.deepEqual(calls, [{ userId, motionId, unitId, choice: "yes", operation: "cast" }]);
    assert.ok(!logs().includes(receipt.salt)); assert.ok(!logs().includes(receipt.leaf_hash));
    assert.ok(!logs().includes(headers.authorization)); assert.ok(!logs().includes(unitId)); assert.ok(!logs().includes('"choice"')); assert.ok(!logs().includes("SECRET"));
  }, { act: async () => ({ kind: "success", operation: "cast", status: 201, receipt: { ...receipt, capability: "SECRET" } }) });
});

test("candidate ballot routes: missing/bad auth and strict body, query, choice and explicit-unit validation", async () => {
  await fixture(async ({ app, headers, calls }) => {
    for (const h of [{}, { authorization: "Bearer SECRET" }]) {
      const r = await app.inject({ method: "POST", url: path, headers: h, payload: { unitId, choice: "yes" } });
      assert.equal(r.statusCode, 401); privateResponse(r);
    }
    for (const payload of [{ choice: "yes" }, { unitId, choice: "abstain" }, { unitId, choice: "yes", userId }, { unitId, choice: "yes", panel: "admin" }, { unitId, choice: "yes", token: "SECRET" }, { unitId, choice: "yes", closesAt: new Date().toISOString() }]) {
      const r = await app.inject({ method: "POST", url: path, headers, payload });
      assert.equal(r.statusCode, 400); privateResponse(r); assert.ok(!r.body.includes("SECRET"));
    }
    for (const url of [path + "?userId=" + userId, path.replace(motionId, "not-a-uuid")]) {
      const r = await app.inject({ method: "POST", url, headers, payload: { unitId, choice: "yes" } });
      assert.equal(r.statusCode, 400); privateResponse(r);
    }
    const malformed = await app.inject({ method: "POST", url: path, headers: { ...headers, "content-type": "application/json" }, payload: '{"SECRET":' });
    assert.equal(malformed.statusCode, 400); privateResponse(malformed);
    assert.equal(calls.length, 0);
  });
});

test("candidate withdrawal: explicit path unit, no request body and empty private 204", async () => {
  await fixture(async ({ app, headers, calls }) => {
    const bad = await app.inject({ method: "DELETE", url: `${path}/${unitId}`, headers, payload: {} });
    assert.equal(bad.statusCode, 400); privateResponse(bad); assert.equal(calls.length, 0);
    const r = await app.inject({ method: "DELETE", url: `${path}/${unitId}`, headers });
    assert.equal(r.statusCode, 204); assert.equal(r.body, ""); privateResponse(r);
    assert.deepEqual(calls, [{ userId, motionId, unitId, operation: "withdraw" }]);
  }, { act: async () => ({ kind: "success", operation: "withdraw", status: 204 }) });
});

for (const [result, status, outcome, errorCode] of [
  [{ kind: "refused", errorCode: "access_refused" }, 403, "refused", "access_refused"],
  [{ kind: "refused", errorCode: "deadline_reached" }, 409, "refused", "deadline_reached"],
  [{ kind: "refused", errorCode: "motion_unavailable" }, 409, "refused", "motion_unavailable"],
  [{ kind: "rejected", errorCode: "motion_not_open" }, 409, "rejected", "motion_not_open"],
  [{ kind: "retry", errorCode: "lock_unavailable" }, 503, "retry", "lock_unavailable"],
  [{ kind: "unknown", errorCode: "SECRET" }, 502, "unknown", "ballot_outcome_unknown"],
  [{ kind: "operator", errorCode: "SECRET" }, 503, "operator", "ballot_unavailable"],
] as const) test(`candidate ballot response preserves ${outcome}/${errorCode} without replay or raw detail`, async () => {
  await fixture(async ({ app, headers, calls }) => {
    for (const operation of ["cast", "withdraw"]) {
      const r = await app.inject(operation === "cast" ? { method: "POST", url: path, headers, payload: { unitId, choice: "yes" } }
        : { method: "DELETE", url: `${path}/${unitId}`, headers });
      assert.equal(r.statusCode, status); assert.deepEqual(r.json(), { outcome, errorCode }); privateResponse(r);
      assert.equal(r.headers["retry-after"], undefined);
    }
    assert.equal(calls.length, 2);
  }, { act: async () => result });
});

test("candidate ballot response never returns another unit's receipt or a thrown exception", async () => {
  for (const act of [async (): Promise<BallotActionResult> => ({ kind: "success", operation: "cast", status: 200, receipt: { ...receipt, unit_id: randomUUID() } }),
    async (): Promise<BallotActionResult> => { throw new Error("SECRET"); }]) {
    await fixture(async ({ app, headers, calls, logs }) => {
      const r = await app.inject({ method: "POST", url: path, headers, payload: { unitId, choice: "yes" } });
      assert.equal(r.statusCode, 502); assert.deepEqual(r.json(), { outcome: "unknown", errorCode: "ballot_outcome_unknown" });
      privateResponse(r); assert.equal(calls.length, 1); assert.ok(!logs().includes("SECRET"));
    }, { act });
  }
});

test("default HTTP composition has no ballot routes or signer/adapter registration", async () => {
  await fixture(async ({ app, headers, calls }) => {
    assert.equal((await app.inject({ method: "POST", url: path, headers, payload: { unitId, choice: "yes" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "DELETE", url: `${path}/${unitId}`, headers })).statusCode, 404);
    assert.equal(calls.length, 0);
  }, { registered: false });
  for (const file of ["src/app.ts", "src/index.ts"]) assert.doesNotMatch(readFileSync(resolve(__dirname, "../..", file), "utf8"), /ballot-routes|motionBallotRoutes|createBallotActionService|createVmsUserTokenSigner/u);
});
