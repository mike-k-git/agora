import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";

import { jwtVerify } from "jose";
import { z } from "zod";

import type { AccountErasureDeliveryEvent } from "../../src/modules/auth/erasure-delivery-repository";
import { createVmsErasureClient } from "../../src/modules/auth/vms-erasure-client";

const fixtures = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const erasureFixtures = resolve(fixtures, "account-erasures");
function json(path: string): unknown { return JSON.parse(readFileSync(path, "utf8")); }
const canonical = z.object({
  type: z.literal("core.account-erased.v1"), schemaVersion: z.literal(1),
  subjectId: z.uuid(), erasedAt: z.string(),
}).strict().parse(json(resolve(erasureFixtures, "request.json")));
const caseSchema = z.object({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.object({
    method: z.literal("PUT"), path: z.string(),
    auth: z.enum(["erasure", "none", "erasure-unknown-key"]),
    body: z.record(z.string(), z.unknown()),
  }).strict(),
  response: z.object({ status: z.number().int(), body: z.record(z.string(), z.unknown()).nullable() }).strict(),
  core: z.enum(["success", "retry", "operator"]),
}).strict();
const cases = readdirSync(erasureFixtures)
  .filter((name) => /^[1-5][0-9][0-9]-.*\.json$/u.test(name)).sort()
  .map((name) => {
    const fixture = caseSchema.parse(json(resolve(erasureFixtures, name)));
    assert.equal(fixture.case, name.slice(0, -5));
    assert.equal(Number(name.slice(0, 3)), fixture.response.status);
    assert.equal(fixture.request.body.$ref, "request.json");
    assert.match(fixture.request.path, /^\/internal\/v1\/account-erasures\/[0-9a-f-]{36}$/u);
    return fixture;
  });
assert.equal(cases.length, 10, "the accepted erasure fixture set must be complete");
const template = z.object({
  $schema: z.literal("../token.schema.json"),
  header: z.object({ alg: z.literal("ES256"), typ: z.literal("voting-erasure+jwt") }).strict(),
  claims: z.object({
    iss: z.literal("core"), aud: z.literal("account-erasure"), sub: z.literal("core"),
    exp: z.string().regex(/^\+[0-9]+s$/u),
  }).strict(),
}).strict().parse(json(resolve(fixtures, "tokens/erasure.json")));
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const servicePublicKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey;
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
const now = new Date("2026-10-05T10:00:00.000Z");
const event: AccountErasureDeliveryEvent = {
  ...canonical, eventId: cases[0]!.request.path.split("/").at(-1)!,
  erasedAt: new Date(canonical.erasedAt), attemptCount: 1,
  leaseToken: randomUUID(), leaseExpiresAt: new Date(now.getTime() + 120_000),
};
function client(transport: typeof fetch, overrides: { baseUrl?: string; requestTimeoutMs?: number; now?: () => Date; privateKeyBase64?: string } = {}) {
  return createVmsErasureClient({
    baseUrl: "http://vms:8000/", issuer: "core", privateKeyBase64,
    requestTimeoutMs: 15_000, now: () => now, fetch: transport, ...overrides,
  });
}

for (const fixture of cases) {
  test(`Core classifies shared erasure case ${fixture.case}`, async () => {
    const result = await client(async (url, init) => {
      assert.equal(String(url), `http://vms:8000${fixture.request.path}`);
      assert.equal(init?.method, fixture.request.method);
      assert.equal(init?.redirect, "error");
      assert.deepEqual(JSON.parse(String(init?.body)), canonical);
      // null in a 204 fixture means no bytes, not a JSON-encoded null body.
      return fixture.response.body === null
        ? new Response(null, { status: fixture.response.status })
        : Response.json(fixture.response.body, { status: fixture.response.status });
    }).deliver(event);
    assert.equal(result.kind, fixture.core === "success" ? "delivered" : fixture.core === "operator" ? "blocked" : "retry");
    if (fixture.response.status === 409) {
      assert.deepEqual(result, { kind: "blocked", errorCode: "http_409" });
    }
  });
}

test("erasure JWT exactly matches the dedicated template and cannot verify with a service key", async () => {
  await client(async (_url, init) => {
    const token = String((init?.headers as Record<string, string>).authorization).slice(7);
    const verified = await jwtVerify(token, publicKey, {
      algorithms: ["ES256"], issuer: "core", audience: "account-erasure", currentDate: now,
    });
    assert.deepEqual(verified.protectedHeader, template.header);
    assert.deepEqual(verified.payload, {
      ...template.claims, exp: Math.floor(now.getTime() / 1_000) + Number(template.claims.exp.slice(1, -1)),
    });
    await assert.rejects(jwtVerify(token, servicePublicKey, { currentDate: now }));
    return new Response(null, { status: 204 });
  }).deliver(event);
});

test("erasure replay keeps event ID and payload and mints fresh credentials", async () => {
  const requests: Array<{ url: string; body: string; token: string }> = [];
  let clock = now;
  const sender = client(async (url, init) => {
    requests.push({ url: String(url), body: String(init?.body), token: String((init?.headers as Record<string, string>).authorization) });
    return new Response(null, { status: 204 });
  }, { now: () => clock });
  assert.deepEqual(await sender.deliver(event), { kind: "delivered" });
  clock = new Date(now.getTime() + 10_000);
  assert.deepEqual(await sender.deliver({ ...event, attemptCount: 2, leaseToken: randomUUID() }), { kind: "delivered" });
  assert.equal(requests[0]!.url, requests[1]!.url);
  assert.equal(requests[0]!.body, requests[1]!.body);
  assert.notEqual(requests[0]!.token, requests[1]!.token);
});

test("terminal and undocumented erasure outcomes never become automatic retries", async () => {
  for (const status of [401, 403, 409, 422, 500]) {
    assert.deepEqual(await client(async () => new Response("not JSON", { status })).deliver(event), {
      kind: "blocked", errorCode: `http_${status}`,
    });
  }
  for (const status of [200, 201, 301, 429, 502, 504]) {
    assert.deepEqual(await client(async () => new Response("unknown", { status })).deliver(event), {
      kind: "blocked", errorCode: "invalid_erasure_response",
    });
  }
  for (const body of ["not JSON", JSON.stringify({ detail: "unknown outage" }), JSON.stringify({ detail: "lock is not available", extra: true })]) {
    assert.deepEqual(await client(async () => new Response(body, { status: 503 })).deliver(event), {
      kind: "blocked", errorCode: "invalid_erasure_response",
    });
  }
  const nonempty = new Response("null");
  Object.defineProperty(nonempty, "status", { value: 204 });
  assert.deepEqual(await client(async () => nonempty).deliver(event), { kind: "blocked", errorCode: "invalid_erasure_response" });
  assert.deepEqual(await client(async () => new Response(null, { status: 204, headers: { "content-length": "4" } })).deliver(event), {
    kind: "blocked", errorCode: "invalid_erasure_response",
  });
});

test("erasure failures before HTTP are blocked and transport failures have sanitized retry codes", async () => {
  let calls = 0;
  const transport: typeof fetch = async () => { calls += 1; return new Response(null, { status: 204 }); };
  for (const invalid of [
    { ...event, eventId: event.eventId.toUpperCase() }, { ...event, subjectId: "not a UUID" },
    { ...event, erasedAt: new Date(NaN) }, { ...event, schemaVersion: 2 },
  ]) {
    assert.deepEqual(await client(transport).deliver(invalid), { kind: "blocked", errorCode: "invalid_erasure_event" });
  }
  assert.deepEqual(await client(transport, { now: () => new Date(NaN) }).deliver(event), { kind: "blocked", errorCode: "erasure_signing_failure" });
  assert.equal(calls, 0);
  assert.deepEqual(await client(async () => { throw new Error(event.subjectId); }).deliver(event), { kind: "retry", errorCode: "transport_failure" });
  const stream = new ReadableStream({ start(controller) { controller.error(new TypeError(event.subjectId)); } });
  assert.deepEqual(await client(async () => new Response(stream, { status: 503 })).deliver(event), { kind: "retry", errorCode: "response_transport_failure" });
  assert.throws(() => client(transport, { baseUrl: "http://user:password@vms:8000" }));
  assert.throws(() => client(transport, { requestTimeoutMs: 0 }));
  const wrongKey = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey;
  assert.throws(() => client(transport, { privateKeyBase64: Buffer.from(wrongKey.export({ format: "pem", type: "pkcs8" })).toString("base64") }));
});

test("erasure HTTP deadline bounds both response headers and contention-body reads", async () => {
  for (const sendHeaders of [false, true]) {
    const server = createServer((_request, response) => {
      if (sendHeaders) {
        response.writeHead(503, { "content-type": "application/json" });
        response.write('{"detail":"');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    try {
      assert.deepEqual(await client(fetch, { baseUrl: `http://127.0.0.1:${address.port}`, requestTimeoutMs: 100 }).deliver(event), {
        kind: "retry", errorCode: sendHeaders ? "response_transport_failure" : "transport_failure",
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    }
  }
});
