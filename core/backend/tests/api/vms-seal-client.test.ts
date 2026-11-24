import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

import { createVmsSealClient, type PreparedSeal, type VmsSealClient } from "../../src/modules/motions/vms-seal-client";

const root = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const directory = resolve(root, "motions-seal");
const motionId = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e";
const hash = "ab".repeat(32), now = new Date("2026-10-25T01:00:00Z");
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
const options = { baseUrl: "http://vms:8000/", privateKeyBase64, requestTimeoutMs: 2_000, now: () => now };
const client = (send: typeof fetch, overrides: Partial<typeof options> = {}) => createVmsSealClient({ ...options, fetch: send, ...overrides });
const receipt = { kind: "anchor-receipt", txHash: hash };
const invalid = { kind: "operator-required", errorCode: "invalid_seal_response" };
const invalidPreparation = { kind: "not-sent", errorCode: "invalid_seal_preparation" };
const transportFailure = { kind: "transport-unknown", errorCode: "seal_transport_failure" };
const bodyFailure = { kind: "transport-unknown", errorCode: "seal_response_transport_failure" };
async function prepare(c: VmsSealClient, id = motionId): Promise<PreparedSeal> {
  const result = await c.prepare(id); assert.equal(result.kind, "prepared");
  if (result.kind !== "prepared") throw new Error("Expected preparation");
  return result.request;
}
async function observe(c: VmsSealClient) { return c.send(await prepare(c)); }

const schema = z.strictObject({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.strictObject({ method: z.literal("POST"), path: z.literal(`/motions/${motionId}/seal`), auth: z.enum(["service", "none", "service-unknown-key"]) }),
  response: z.strictObject({ status: z.number().int(), body: z.record(z.string(), z.unknown()) }),
  core: z.enum(["success", "retry", "reconcile", "operator"]),
});
const names = ["200-replayed", "200-sealed", "401-invalid-token", "401-no-header", "404-unknown-motion",
  "409-chain-mismatch", "409-no-roster-commitment", "409-not-open", "409-proof-row-mismatch", "409-roster-diverged",
  "500-anchor-reverted", "500-ballot-weight-disagrees", "500-roster-weights-disagree", "503-anchoring-incomplete", "503-chain-unavailable", "503-insufficient-funds", "503-lock"];
const errors: Record<string, string> = {
  "401-invalid-token": "http_401", "401-no-header": "http_401", "404-unknown-motion": "http_404",
  "409-chain-mismatch": "chain_commitment_mismatch", "409-no-roster-commitment": "no_roster_commitment",
  "409-not-open": "motion_not_open", "409-proof-row-mismatch": "proof_commitment_mismatch",
  "409-roster-diverged": "roster_diverged_from_anchor",
  "500-anchor-reverted": "http_500", "500-ballot-weight-disagrees": "http_500", "500-roster-weights-disagree": "http_500",
  "503-anchoring-incomplete": "anchoring_incomplete", "503-chain-unavailable": "chain_unavailable",
  "503-insufficient-funds": "anchor_insufficient_funds", "503-lock": "lock_unavailable",
};
assert.deepEqual(readdirSync(directory).filter((name) => /^\d{3}-.*\.json$/u.test(name)).sort(), names.map((name) => `${name}.json`).sort(),
  "Review actual provider amendments; do not skip or synthesize SEAL cases");
const service = z.strictObject({
  $schema: z.literal("../token.schema.json"), header: z.strictObject({ alg: z.literal("ES256"), typ: z.literal("voting-service+jwt") }),
  claims: z.strictObject({ iss: z.literal("core"), aud: z.literal("open-seal"), sub: z.literal("core"), exp: z.literal("+240s") }),
}).parse(JSON.parse(readFileSync(resolve(root, "tokens/service.json"), "utf8")));

for (const name of names) test(`SEAL client consumes shared ${name} with one authenticated bodyless send`, async () => {
  const fixture = schema.parse(JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8")));
  assert.equal(fixture.case, name); assert.equal(fixture.response.status, Number(name.slice(0, 3)));
  let body = fixture.response.body;
  if (fixture.core === "success") {
    const matcher = z.strictObject({ tx_hash: z.strictObject({ $match: z.literal("^[0-9a-f]{64}$") }) }).parse(body);
    assert.match(hash, new RegExp(matcher.tx_hash.$match)); body = { tx_hash: hash };
  }
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const c = client(async (url, init) => { calls.push({ url: String(url), init }); return Response.json(body, { status: fixture.response.status }); });
  const request = await prepare(c); assert.equal(calls.length, 0, "local signing must never send");
  const result = await c.send(request);
  const classes = { success: "anchor-receipt", retry: "documented-retry", reconcile: "reconcile-required", operator: "operator-required" };
  assert.equal(result.kind, classes[fixture.core]);
  if (fixture.core !== "success") assert.deepEqual(result, { kind: classes[fixture.core], errorCode: errors[name] });
  if (name === "500-ballot-weight-disagrees") {
    assert.deepEqual(fixture.response, { status: 500, body: { detail: "ballot_weight_disagrees" } });
    assert.equal(fixture.core, "operator");
    assert.deepEqual(result, { kind: "operator-required", errorCode: "http_500" });
  }
  if (fixture.core === "success") assert.deepEqual(result, receipt);
  assert.deepEqual(await c.send(request), invalidPreparation);
  assert.equal(calls.length, 1, "no automatic retry or service-token refresh, including invalid_token");
  const call = calls[0]!;
  assert.equal(call.url, `http://vms:8000${fixture.request.path}`);
  assert.equal(call.init?.method, fixture.request.method); assert.equal(Object.hasOwn(call.init!, "body"), false);
  const headers = new Headers(call.init?.headers);
  assert.equal(headers.get("content-type"), null); assert.equal(headers.get("cookie"), null);
  assert.equal(call.init?.redirect, "error"); assert.equal(call.init?.credentials, "omit"); assert.equal(call.init?.cache, "no-store");
  const verified = await jwtVerify(headers.get("authorization")!.slice(7), publicKey, {
    algorithms: [service.header.alg], issuer: service.claims.iss, audience: service.claims.aud, currentDate: now,
  });
  assert.deepEqual(verified.protectedHeader, service.header);
  assert.deepEqual(verified.payload, { ...service.claims, exp: now.getTime() / 1_000 + 240 });
});

test("SEAL handles expose no credential and cannot be forged, cloned, transferred or reused concurrently", async () => {
  let sends = 0;
  const c = client(async () => { sends++; return Response.json({ tx_hash: hash }); });
  const other = client(async () => { throw new Error("Foreign client must not send"); });
  const request = await prepare(c, motionId.toUpperCase());
  assert.deepEqual(Reflect.ownKeys(request), []); assert.equal(Object.isFrozen(request), true);
  assert.equal(JSON.stringify(request), "{}");
  for (const forged of [{}, structuredClone(request), null, "PRIVATE"]) {
    assert.deepEqual(await c.send(forged as unknown as PreparedSeal), invalidPreparation);
  }
  assert.deepEqual(await other.send(request), invalidPreparation);
  const results = await Promise.all([c.send(request), c.send(request)]);
  assert.deepEqual(results, [receipt, invalidPreparation]); assert.equal(sends, 1);
});

test("SEAL invalid target and clock are local failures before signing or sending", async () => {
  let sends = 0, clocks = 0;
  const c = client(async () => { sends++; return Response.json({ tx_hash: hash }); }, { now: () => { clocks++; return now; } });
  for (const id of ["", "PRIVATE", "../other?PRIVATE", `${motionId}/cancel`]) {
    assert.deepEqual(await c.prepare(id), { kind: "not-sent", errorCode: "invalid_seal_target" });
  }
  assert.equal(clocks, 0); assert.equal(sends, 0);
  for (const clock of [() => new Date(NaN), () => new Date(-1), () => { throw new Error("PRIVATE"); }]) {
    assert.deepEqual(await client(async () => { sends++; return Response.json({ tx_hash: hash }); }, { now: clock }).prepare(motionId),
      { kind: "not-sent", errorCode: "invalid_seal_clock" });
  }
  assert.equal(sends, 0);
});

test("SEAL signing failure remains local and sanitized", async (t) => {
  t.mock.method(SignJWT.prototype, "sign", async () => { throw new Error("PRIVATE_KEY_PROVIDER"); });
  let sends = 0;
  assert.deepEqual(await client(async () => { sends++; return Response.json({ tx_hash: hash }); }).prepare(motionId),
    { kind: "not-sent", errorCode: "seal_signing_failure" });
  assert.equal(sends, 0);
});

test("SEAL stalled signing is bounded and never yields a prepared credential or send", async (t) => {
  t.mock.method(SignJWT.prototype, "sign", () => new Promise<string>(() => {}));
  let sends = 0;
  assert.deepEqual(await client(async () => { sends++; return Response.json({ tx_hash: hash }); }, { requestTimeoutMs: 60 }).prepare(motionId),
    { kind: "not-sent", errorCode: "seal_deadline_reached" });
  assert.equal(sends, 0);
});

test("SEAL waiting between prepare/send consumes the same monotonic budget, not a reset deadline", async (t) => {
  const timeoutMs = 5_000;
  let monotonicMs = 0;
  t.mock.method(performance, "now", () => monotonicMs);
  let sends = 0;
  const c = client(async () => { sends++; return Response.json({ tx_hash: hash }); }, { requestTimeoutMs: timeoutMs });
  const request = await prepare(c);
  monotonicMs += timeoutMs;
  assert.deepEqual(await c.send(request), { kind: "not-sent", errorCode: "seal_deadline_reached" });
  assert.deepEqual(await c.send(request), invalidPreparation); assert.equal(sends, 0);
});

test("SEAL post-clock gates refuse overdue preparation and fetch after synchronous scheduling pauses", async () => {
  for (const phase of ["prepare", "send"] as const) {
    let clocks = 0, sends = 0;
    const c = client(async () => { sends++; return Response.json({ tx_hash: hash }); }, { requestTimeoutMs: 80, now: () => {
      if (++clocks === (phase === "prepare" ? 2 : 3)) {
        const until = performance.now() + 110;
        while (performance.now() < until) { /* Cannot preempt synchronous JS; must recheck afterwards. */ }
      }
      return now;
    } });
    assert.deepEqual(phase === "prepare" ? await c.prepare(motionId) : await c.send(await prepare(c)),
      { kind: "not-sent", errorCode: "seal_deadline_reached" });
    assert.equal(sends, 0);
  }
});

test("SEAL send rechecks prepared credential expiry, backwards and broken clocks without fetch", async () => {
  for (const change of ["expired", "backwards", "invalid", "throws"] as const) {
    let changed = false, sends = 0;
    const c = client(async () => { sends++; return Response.json({ tx_hash: hash }); }, { now: () => {
      if (!changed) return now;
      if (change === "throws") throw new Error("PRIVATE_CLOCK");
      return new Date(change === "invalid" ? NaN : now.getTime() + (change === "expired" ? 240_000 : -1_000));
    } });
    const request = await prepare(c); changed = true;
    assert.deepEqual(await c.send(request), { kind: "not-sent", errorCode: change === "invalid" || change === "throws"
      ? "invalid_seal_clock" : "seal_credential_expired" });
    assert.equal(sends, 0);
  }
});

test("SEAL constructor sanitizes URL/key failures and requires an explicit bounded budget", () => {
  for (const baseUrl of ["PRIVATE", "file:///PRIVATE", "http://user:PRIVATE@vms", "http://vms?PRIVATE", "http://vms/#PRIVATE"]) {
    assert.throws(() => createVmsSealClient({ ...options, baseUrl }), /^Error: Invalid VMS SEAL base URL$/u);
  }
  for (const requestTimeoutMs of [0, -1, NaN, Infinity, 1.5, 240_000, 2_147_483_648]) {
    assert.throws(() => createVmsSealClient({ ...options, requestTimeoutMs }), /^Error: Invalid VMS SEAL timeout$/u);
  }
  const wrong = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey;
  for (const key of ["PRIVATE_KEY", Buffer.from(wrong.export({ type: "pkcs8", format: "pem" })).toString("base64")]) {
    assert.throws(() => createVmsSealClient({ ...options, privateKeyBase64: key }), /^Error: VMS SEAL requires an ES256 P-256 private key$/u);
  }
});

test("SEAL malformed success and unknown/malformed error bodies stay operator observations", async () => {
  for (const body of [null, [], {}, { tx_hash: hash + "\n" }, { tx_hash: hash + "\r" }, { tx_hash: hash + "\u2028" },
    { tx_hash: "AB".repeat(32) }, { tx_hash: "0x" + hash }, { tx_hash: hash, outcome: "passed" }]) {
    assert.deepEqual(await observe(client(async () => Response.json(body))), invalid);
  }
  for (const status of [200, 409, 503]) for (const text of ["", "PRIVATE", "{", '{"detail":"PRIVATE"}', '{"detail":"lock is not available","extra":true}']) {
    assert.deepEqual(await observe(client(async () => new Response(text, { status }))), invalid);
  }
  for (const status of [201, 204, 302, 429]) assert.deepEqual(await observe(client(async () => new Response(null, { status }))), invalid);
});

test("SEAL error status is handled before stalled/malformed bodies, with no service-token retry", async () => {
  for (const status of [401, 403, 404, 422, 500, 502, 504, 599]) {
    let cancelled = false, sends = 0;
    const c = client(async () => { sends++; return new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }), { status }); });
    assert.deepEqual(await observe(c), { kind: "operator-required", errorCode: `http_${status}` });
    assert.equal(sends, 1); assert.equal(cancelled, true);
  }
});

test("SEAL size and UTF-8 validation fail closed without inventing a receipt", async () => {
  for (const response of [new Response(JSON.stringify({ tx_hash: hash }) + " ".repeat(16_384)),
    new Response(new Uint8Array([0xc3, 0x28])), new Response(new Uint8Array([0xc3]))]) {
    assert.deepEqual(await observe(client(async () => response)), invalid);
  }
  let cancelled = false;
  const oversized = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new Uint8Array(9_000)); controller.enqueue(new Uint8Array(9_000));
  }, cancel() { cancelled = true; } });
  assert.deepEqual(await observe(client(async () => new Response(oversized))), invalid); assert.equal(cancelled, true);
  const bytes = new TextEncoder().encode(JSON.stringify({ tx_hash: hash }));
  const split = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close();
  } });
  assert.deepEqual(await observe(client(async () => new Response(split))), receipt);
});

test("SEAL fetch-entry failures and lost response streams are unknown, never local no-send or automatic retry", async () => {
  for (const send of [async () => { throw new Error("PRIVATE_PROVIDER"); }, () => { throw new Error("PRIVATE_PROVIDER"); }]) {
    const c = client(send), request = await prepare(c);
    assert.deepEqual(await c.send(request), transportFailure); assert.deepEqual(await c.send(request), invalidPreparation);
  }
  assert.deepEqual(await observe(client(async () => new Response(new ReadableStream({ start(controller) {
    controller.error(new Error("PRIVATE_STREAM"));
  } })))), bodyFailure);
});

test("SEAL ignored abort and late headers are bounded, cancelled and never reused", async () => {
  let deliver!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { deliver = resolve; });
  let signal: AbortSignal | null | undefined, cancelled = false;
  const c = client(async (_url, init) => { signal = init?.signal; return pending; }, { requestTimeoutMs: 80 });
  const request = await prepare(c); assert.deepEqual(await c.send(request), transportFailure); assert.equal(signal?.aborted, true);
  deliver(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
  await nextTurn(); assert.equal(cancelled, true); assert.deepEqual(await c.send(request), invalidPreparation);
  const stalled = new ReadableStream<Uint8Array>({ cancel() { return new Promise(() => {}); } });
  assert.deepEqual(await observe(client(async () => new Response(stalled), { requestTimeoutMs: 80 })), bodyFailure);
});

test("SEAL header/body waiting uses only the budget remaining after preparation delay", async () => {
  const c = client(async () => new Response(new ReadableStream<Uint8Array>()), { requestTimeoutMs: 250 });
  const request = await prepare(c); await delay(170);
  const result = await Promise.race([c.send(request), delay(140).then(() => ({ kind: "watchdog" }))]);
  assert.deepEqual(result, bodyFailure, "send must not restart the full 250ms budget");
});

test("real SEAL HTTP preserves bodyless trusted path, refuses redirects and bounds headers/body", async () => {
  let mode: "success" | "redirect" | "headers" | "body" = "success";
  const requests: Array<{ url: string | undefined; method: string | undefined; bytes: number; contentType: string | undefined }> = [];
  const server = createServer((request, response) => {
    let bytes = 0; request.on("data", (chunk: Buffer) => { bytes += chunk.byteLength; });
    request.on("end", () => {
      requests.push({ url: request.url, method: request.method, bytes, contentType: request.headers["content-type"] });
      if (mode === "success") { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ tx_hash: hash })); }
      if (mode === "redirect") { response.writeHead(302, { location: "/PRIVATE" }); response.end(); }
      if (mode === "body") { response.writeHead(200, { "content-type": "application/json" }); response.write('{"tx_hash":'); }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const c = createVmsSealClient({ ...options, baseUrl: `http://127.0.0.1:${address.port}/prefix/`, requestTimeoutMs: 200 });
  try {
    assert.deepEqual(await observe(c), receipt);
    mode = "redirect"; assert.deepEqual(await observe(c), transportFailure);
    mode = "headers"; assert.deepEqual(await observe(c), transportFailure);
    mode = "body"; assert.deepEqual(await observe(c), bodyFailure);
    assert.deepEqual(requests, Array.from({ length: 4 }, () => ({ url: `/prefix/motions/${motionId}/seal`, method: "POST", bytes: 0, contentType: undefined })));
  } finally {
    server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("SEAL transport has no persistence/scheduler runtime importer", () => {
  const source = resolve(__dirname, "../../src");
  for (const file of ["app.ts", "index.ts"]) assert.doesNotMatch(readFileSync(resolve(source, file), "utf8"), /vms-seal-client|createVmsSealClient/u);
  assert.doesNotMatch(readFileSync(resolve(source, "modules/motions/vms-seal-client.ts"), "utf8"), /generated\/prisma|outbox|setInterval|console\.|logger\./u);
});
