import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";

import { jwtVerify } from "jose";
import { z } from "zod";

import { Prisma } from "../../src/generated/prisma/client";
import {
  InvalidMotionOpenSnapshotError,
  serializeMotionOpen,
  type FrozenMotionOpenSnapshot,
} from "../../src/modules/motions/open-payload";
import { createVmsOpenClient } from "../../src/modules/motions/vms-open-client";

// Both sides read the accepted artifacts. Missing or malformed fixtures fail
// collection, rather than silently replacing them with consumer-owned copies.
const fixtures = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const openFixtures = resolve(fixtures, "motions-open");
const rowSchema = z.object({ user_id: z.uuid(), unit_id: z.uuid(), weight: z.string() }).strict();
const payloadSchema = z.object({
  id: z.uuid(),
  threshold: z.string(),
  quorum_basis: z.literal("headcount"),
  quorum_threshold: z.string(),
  roster: z.array(rowSchema),
}).strict();
const caseSchema = z.object({
  $schema: z.literal("../case.schema.json"),
  case: z.string(),
  state: z.string(),
  request: z.object({
    method: z.literal("POST"),
    path: z.literal("/motions/open"),
    auth: z.enum(["service", "none", "service-unknown-key"]),
    body: z.record(z.string(), z.unknown()),
  }).strict(),
  response: z.object({ status: z.number().int(), body: z.record(z.string(), z.unknown()) }).strict(),
  core: z.enum(["success", "retry", "retry-or-cancel", "conflict", "cancelled", "operator"]),
}).strict();
function json(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}
const canonical = payloadSchema.parse(json(resolve(openFixtures, "request.json")));
const cases = readdirSync(openFixtures)
  .filter((name) => /^[1-5][0-9][0-9]-.*\.json$/u.test(name))
  .sort()
  .map((name) => {
    const fixture = caseSchema.parse(json(resolve(openFixtures, name)));
    assert.equal(fixture.case, name.slice(0, -5));
    assert.equal(Number(name.slice(0, 3)), fixture.response.status);
    assert.equal(fixture.request.body.$ref, "request.json");
    const { $ref: _ref, ...overrides } = fixture.request.body;
    payloadSchema.parse({ ...canonical, ...overrides });
    return fixture;
  });
assert.equal(cases.length, 18, "the accepted OPEN fixture set must be complete");

const tokenTemplate = z.object({
  $schema: z.literal("../token.schema.json"),
  header: z.object({ alg: z.literal("ES256"), typ: z.literal("voting-service+jwt") }).strict(),
  claims: z.object({
    iss: z.literal("core"), aud: z.literal("open-seal"), sub: z.literal("core"),
    exp: z.string().regex(/^\+[0-9]+s$/u),
  }).strict(),
}).strict().parse(json(resolve(fixtures, "tokens/service.json")));

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
const now = new Date("2026-10-01T10:00:00.000Z");
const txHash = "ab".repeat(32);
const snapshot: FrozenMotionOpenSnapshot = {
  motionId: canonical.id,
  passingThreshold: new Prisma.Decimal(canonical.threshold),
  quorumBasis: "HEADCOUNT",
  quorumThreshold: new Prisma.Decimal(canonical.quorum_threshold),
  units: [...new Set(canonical.roster.map((row) => row.unit_id))].map((unitId) => {
    const rows = canonical.roster.filter((row) => row.unit_id === unitId);
    return {
      unitId,
      weight: new Prisma.Decimal(rows[0]!.weight),
      authorizations: rows.map((row) => ({ userId: row.user_id })),
    };
  }),
};
function client(fetchImplementation: typeof fetch, overrides: { baseUrl?: string; requestTimeoutMs?: number; now?: () => Date } = {}) {
  return createVmsOpenClient({
    baseUrl: "http://vms:8000/", privateKeyBase64, requestTimeoutMs: 40_000,
    now: () => now, fetch: fetchImplementation, ...overrides,
  });
}

test("OPEN serialization matches the shared request and is stable across snapshot order", () => {
  assert.deepEqual(serializeMotionOpen(snapshot), canonical);
  const shuffled = {
    ...snapshot,
    units: [...snapshot.units].reverse().map((unit) => ({
      ...unit, authorizations: [...unit.authorizations].reverse(),
    })),
  };
  assert.deepEqual(serializeMotionOpen(shuffled), canonical);
});

test("OPEN serialization preserves one account's authorizations for several units", () => {
  const userId = canonical.roster[0]!.user_id;
  const payload = serializeMotionOpen({
    ...snapshot,
    units: snapshot.units.map((unit) => ({ ...unit, authorizations: [{ userId }] })),
  });
  assert.equal(payload.roster.length, 2);
  assert.deepEqual(payload.roster.map((row) => row.user_id), [userId, userId]);
  assert.equal(new Set(payload.roster.map((row) => row.unit_id)).size, 2);
});

test("OPEN serialization rejects corrupt snapshots without rounding or deduplicating", () => {
  const unit = snapshot.units[0]!;
  const invalid: FrozenMotionOpenSnapshot[] = [
    { ...snapshot, units: [] },
    { ...snapshot, units: [{ ...unit, authorizations: [] }] },
    { ...snapshot, units: [unit, unit] },
    { ...snapshot, units: [{ ...unit, authorizations: [unit.authorizations[0]!, unit.authorizations[0]!] }] },
    { ...snapshot, units: [{ ...unit, weight: new Prisma.Decimal("0") }] },
    { ...snapshot, units: [{ ...unit, weight: new Prisma.Decimal("1.00001") }] },
    { ...snapshot, passingThreshold: new Prisma.Decimal("0.50001") },
    { ...snapshot, passingThreshold: new Prisma.Decimal("NaN") },
    { ...snapshot, passingThreshold: new Prisma.Decimal("0") },
    { ...snapshot, passingThreshold: new Prisma.Decimal("1.1") },
    { ...snapshot, quorumThreshold: new Prisma.Decimal("-0.1") },
    { ...snapshot, quorumThreshold: new Prisma.Decimal("1.1") },
    { ...snapshot, motionId: "not-a-uuid" },
  ];
  for (const input of invalid) {
    assert.throws(() => serializeMotionOpen(input), InvalidMotionOpenSnapshotError);
  }
});

for (const fixture of cases) {
  test(`Core classifies the shared OPEN case ${fixture.case}`, async () => {
    let calls = 0;
    const result = await client(async (url, init) => {
      calls += 1;
      assert.equal(String(url), `http://vms:8000${fixture.request.path}`);
      assert.equal(init?.method, fixture.request.method);
      assert.equal(init?.redirect, "error");
      assert.deepEqual(JSON.parse(String(init?.body)), canonical);
      // auth/state and invalid request overrides describe the provider setup.
      // Core always sends its valid snapshot and credential, even when testing
      // how it handles a provider's authentication/validation failure response.
      let body = fixture.response.body;
      if (fixture.core === "success") {
        const matcher = z.object({ $match: z.string() }).strict().parse(body.tx_hash);
        const match = new RegExp(matcher.$match, "u").exec(txHash);
        assert.equal(match?.[0], txHash);
        body = { tx_hash: txHash };
      }
      return new Response(JSON.stringify(body), { status: fixture.response.status });
    }).open(snapshot);
    assert.equal(result.kind, fixture.core);
    if (result.kind === "success") assert.equal(result.txHash, txHash);
    assert.equal(calls, 1, "the client must not perform blind automatic retries");
  });
}

test("Core OPEN JWT header and claims match the shared service template", async () => {
  await client(async (_url, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("content-type"), "application/json");
    const token = headers.get("authorization")!.slice(7);
    const verified = await jwtVerify(token, publicKey, {
      algorithms: [tokenTemplate.header.alg],
      issuer: tokenTemplate.claims.iss,
      audience: tokenTemplate.claims.aud,
      currentDate: now,
    });
    assert.deepEqual(verified.protectedHeader, tokenTemplate.header);
    assert.deepEqual(verified.payload, {
      ...tokenTemplate.claims,
      exp: Math.floor(now.getTime() / 1_000) + Number(tokenTemplate.claims.exp.slice(1, -1)),
    });
    return Response.json({ tx_hash: txHash });
  }).open(snapshot);
});

test("Core rejects malformed success and undocumented OPEN outcomes", async () => {
  const invalid = [
    { status: 200, body: { tx_hash: `0x${txHash}` } },
    { status: 200, body: { tx_hash: txHash.toUpperCase() } },
    { status: 200, body: { tx_hash: `${txHash}\n` } },
    { status: 200, body: { tx_hash: txHash, extra: true } },
    { status: 200, body: {} },
    { status: 201, body: { tx_hash: txHash } },
    { status: 409, body: { detail: "undocumented conflict" } },
    { status: 503, body: { detail: "undocumented outage" } },
    { status: 503, body: { detail: "lock is not available", extra: true } },
    { status: 502, body: { detail: "gateway error" } },
  ];
  for (const response of invalid) {
    assert.deepEqual(await client(async () => Response.json(response.body, { status: response.status })).open(snapshot), {
      kind: "operator", errorCode: "invalid_open_response",
    });
  }
  for (const status of [200, 409, 503]) {
    assert.deepEqual(await client(async () => new Response("not JSON", { status })).open(snapshot), {
      kind: "operator", errorCode: "invalid_open_response",
    });
  }
  for (const status of [401, 403, 422, 500]) {
    assert.deepEqual(await client(async () => new Response("not JSON", { status })).open(snapshot), {
      kind: "operator", errorCode: `http_${status}`,
    });
  }
});

test("transport failures remain retryable without exposing payloads or remote error text", async () => {
  assert.deepEqual(await client(async () => { throw new Error(canonical.roster[0]!.user_id); }).open(snapshot), {
    kind: "retry", errorCode: "transport_failure",
  });
  const stream = new ReadableStream({
    start(controller) { controller.error(new TypeError("connection lost")); },
  });
  assert.deepEqual(await client(async () => new Response(stream)).open(snapshot), {
    kind: "retry", errorCode: "response_transport_failure",
  });
});

test("OPEN timeout bounds both response headers and response-body reads", async () => {
  for (const sendHeaders of [false, true]) {
    const server = createServer((_request, response) => {
      if (sendHeaders) {
        response.writeHead(200, { "content-type": "application/json" });
        response.write('{"tx_hash":"');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    try {
      const result = await client(fetch, {
        baseUrl: `http://127.0.0.1:${address.port}`,
        requestTimeoutMs: 100,
      }).open(snapshot);
      assert.equal(result.kind, "retry");
      assert.equal(result.errorCode, sendHeaders ? "response_transport_failure" : "transport_failure");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    }
  }
});

test("invalid snapshots and signing configuration fail before HTTP delivery", async () => {
  let calls = 0;
  const transport: typeof fetch = async () => { calls += 1; return Response.json({ tx_hash: txHash }); };
  await assert.rejects(client(transport).open({ ...snapshot, units: [] }), InvalidMotionOpenSnapshotError);
  await assert.rejects(client(transport, { now: () => new Date(NaN) }).open(snapshot));
  assert.throws(() => client(transport, { requestTimeoutMs: 0 }));
  assert.throws(() => client(transport, { baseUrl: "http://user:password@vms:8000" }));
  const wrongKey = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey;
  assert.throws(() => createVmsOpenClient({
    baseUrl: "http://vms:8000", requestTimeoutMs: 40_000,
    privateKeyBase64: Buffer.from(wrongKey.export({ format: "pem", type: "pkcs8" })).toString("base64"),
  }));
  assert.equal(calls, 0);
});
