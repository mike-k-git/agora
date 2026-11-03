import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test } from "node:test";

import { jwtVerify } from "jose";
import { z } from "zod";

import { createVmsStateClient } from "../../src/modules/motions/vms-state-client";

const root = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const directory = resolve(root, "motions-state");
const motionId = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e";
const body = { motion_id: motionId, motion_status: "open", anchored_tx: "ab".repeat(32), on_chain: null };
const now = new Date("2026-10-25T00:00:00Z");
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
const options = { baseUrl: "http://vms:8000/", privateKeyBase64, requestTimeoutMs: 2_000, now: () => now };
const client = (send: typeof fetch, overrides: Partial<typeof options> = {}) =>
  createVmsStateClient({ ...options, fetch: send, ...overrides });
const observed = { kind: "observed", state: body };
const responseFailure = { kind: "operator", errorCode: "state_response_failure" };
const transportFailure = { kind: "operator", errorCode: "state_transport_failure" };
const invalid = { kind: "operator", errorCode: "invalid_state_response" };

const schema = z.strictObject({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.strictObject({ method: z.literal("GET"), path: z.string(), auth: z.enum(["service", "none", "service-unknown-key"]) }),
  response: z.strictObject({ status: z.number().int(), body: z.record(z.string(), z.unknown()) }),
  core: z.enum(["success", "operator"]),
});
const names = ["200-anchoring-off-chain", "200-anchoring-on-chain", "200-anchoring-unreadable", "200-cancelled",
  "200-open", "200-sealed", "200-sealing", "401-invalid-token", "401-no-header", "404-unknown-motion"];
assert.deepEqual(readdirSync(directory).filter((name) => /^\d{3}-.*\.json$/u.test(name)).sort(), names.map((name) => `${name}.json`).sort());
const service = z.strictObject({
  $schema: z.literal("../token.schema.json"),
  header: z.strictObject({ alg: z.literal("ES256"), typ: z.literal("voting-service+jwt") }),
  claims: z.strictObject({ iss: z.literal("core"), aud: z.literal("open-seal"), sub: z.literal("core"), exp: z.literal("+240s") }),
}).parse(JSON.parse(readFileSync(resolve(root, "tokens/service.json"), "utf8")));

for (const name of names) test(`authenticated state transport consumes shared ${name} directly`, async () => {
  const fixture = schema.parse(JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8")));
  assert.equal(fixture.case, name);
  assert.equal(fixture.response.status, Number(name.slice(0, 3)));
  const providerBody = { ...fixture.response.body };
  if (providerBody.anchored_tx !== undefined && providerBody.anchored_tx !== null) {
    const matcher = z.strictObject({ $match: z.literal("^[0-9a-f]{64}$") }).parse(providerBody.anchored_tx);
    assert.match(body.anchored_tx, new RegExp(matcher.$match));
    providerBody.anchored_tx = body.anchored_tx;
  }
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const result = await client(async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(providerBody, { status: fixture.response.status });
  }).read(motionId);
  assert.equal(result.kind === "observed" ? "success" : result.kind, fixture.core);
  if (result.kind === "observed") assert.deepEqual(result.state, providerBody);
  assert.equal(calls.length, 1, "even invalid_token is terminal: no unattended token refresh/resend");
  const call = calls[0]!;
  assert.equal(call.url, `http://vms:8000${fixture.request.path}`);
  assert.equal(fixture.request.path, `/motions/${motionId}`);
  assert.equal(call.init?.method, fixture.request.method);
  assert.equal(Object.hasOwn(call.init!, "body"), false);
  assert.equal(new Headers(call.init?.headers).get("content-type"), null);
  assert.equal(call.init?.redirect, "error");
  assert.equal(call.init?.cache, "no-store");
  assert.equal(call.init?.credentials, "omit");
  const token = new Headers(call.init?.headers).get("authorization")!.slice(7);
  const verified = await jwtVerify(token, publicKey, { algorithms: [service.header.alg], issuer: service.claims.iss,
    audience: service.claims.aud, currentDate: now });
  assert.deepEqual(verified.protectedHeader, service.header);
  assert.deepEqual(verified.payload, { ...service.claims, exp: now.getTime() / 1_000 + 240 });
});

test("state requests reject invalid targets before signing or sending and sanitize clock failures", async () => {
  let calls = 0;
  let clocks = 0;
  const send: typeof fetch = async () => { calls++; return Response.json(body); };
  const reader = client(send, { now: () => { clocks++; return now; } });
  for (const id of ["", "../other?token=PRIVATE", "https://private.example/", `${motionId}/tally`]) {
    assert.deepEqual(await reader.read(id), { kind: "operator", errorCode: "invalid_state_context" });
  }
  assert.equal(clocks, 0); assert.equal(calls, 0);
  for (const clock of [() => new Date(NaN), () => new Date(-1), () => { throw new Error("PRIVATE"); }]) {
    assert.deepEqual(await client(send, { now: clock }).read(motionId), { kind: "operator", errorCode: "state_signing_failure" });
  }
  let samples = 0;
  assert.deepEqual(await client(send, { now: () => samples++ ? new Date(now.getTime() + 240_000) : now }).read(motionId),
    { kind: "operator", errorCode: "state_signing_failure" });
  assert.equal(calls, 0);
});

test("state configuration refuses unsafe URLs, wrong keys and unbounded budgets without copying input", () => {
  for (const baseUrl of ["PRIVATE", "file:///PRIVATE", "http://user:PRIVATE@vms", "http://vms?PRIVATE", "http://vms/#PRIVATE"]) {
    assert.throws(() => createVmsStateClient({ ...options, baseUrl }), /^Error: Invalid VMS state base URL$/u);
  }
  for (const requestTimeoutMs of [0, -1, NaN, Infinity, 1.5, 240_000, 2_147_483_648]) {
    assert.throws(() => createVmsStateClient({ ...options, requestTimeoutMs }), /^Error: Invalid VMS state timeout$/u);
  }
  const wrongKey = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey;
  for (const key of ["PRIVATE", Buffer.from(wrongKey.export({ format: "pem", type: "pkcs8" })).toString("base64")]) {
    assert.throws(() => createVmsStateClient({ ...options, privateKeyBase64: key }), /^Error: VMS state requires an ES256 P-256 private key$/u);
  }
});

test("state response validates exact identity/schema and never returns raw upstream content", async () => {
  for (const value of [{ ...body, motion_id: randomUUID() }, { ...body, extra: "PRIVATE" }, { ...body, on_chain: true },
    { ...body, anchored_tx: 0 }, { ...body, motion_status: "PRIVATE" }, null, []]) {
    assert.deepEqual(await client(async () => Response.json(value)).read(motionId), invalid);
  }
  for (const text of ["", "PRIVATE", "{", "null PRIVATE"]) {
    assert.deepEqual(await client(async () => new Response(text)).read(motionId), responseFailure);
  }
  assert.deepEqual(await client(async () => new Response(new Uint8Array([0xc3, 0x28]))).read(motionId), responseFailure);
});

test("upstream error status precedes stalled/malformed body handling with no retry or inferred state", async () => {
  for (const status of [401, 403, 404, 422, 500, 502, 503, 599]) {
    let cancelled = false;
    let calls = 0;
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    assert.deepEqual(await client(async () => { calls++; return new Response(stream, { status }); }).read(motionId),
      { kind: "operator", errorCode: "state_upstream_failure" });
    assert.equal(calls, 1); assert.equal(cancelled, true);
  }
  for (const status of [201, 204, 302, 409, 429]) {
    assert.deepEqual(await client(async () => new Response(null, { status })).read(motionId), invalid);
  }
});

test("state transport failures and synchronous throws are sanitized without a second send", async () => {
  for (const send of [async () => { throw new Error("PRIVATE"); }, () => { throw new Error("PRIVATE"); }]) {
    assert.deepEqual(await client(send).read(motionId), transportFailure);
  }
  assert.deepEqual(await client(async () => new Response(new ReadableStream({ start(controller) {
    controller.error(new Error("PRIVATE"));
  } }))).read(motionId), responseFailure);
});

test("total deadline bounds transports/readers that ignore abort and cancels late headers", async () => {
  let deliver!: (value: Response) => void;
  let signal: AbortSignal | null | undefined;
  const pending = new Promise<Response>((resolve) => { deliver = resolve; });
  assert.deepEqual(await client(async (_url, init) => { signal = init?.signal; return pending; }, { requestTimeoutMs: 60 }).read(motionId), transportFailure);
  assert.equal(signal?.aborted, true);
  let cancelled = false;
  deliver(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
  await nextTurn();
  assert.equal(cancelled, true);
  const stream = new ReadableStream<Uint8Array>({ cancel() { return new Promise(() => {}); } });
  assert.deepEqual(await client(async () => new Response(stream), { requestTimeoutMs: 60 }).read(motionId), responseFailure);
});

test("response limit is byte-based across chunks and incomplete/malformed bodies never yield an observation", async () => {
  // A syntactically valid, complete oversized document must be refused too;
  // a timeout or JSON parse failure must not mask a removed size guard.
  assert.deepEqual(await client(async () => new Response(JSON.stringify(body) + " ".repeat(16_384))).read(motionId), responseFailure);
  for (const chunks of [[new Uint8Array(16_385)], [new Uint8Array(9_000), new Uint8Array(9_000)]]) {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
    }, cancel() { cancelled = true; } });
    assert.deepEqual(await client(async () => new Response(stream)).read(motionId), responseFailure);
    assert.equal(cancelled, true);
  }
  const encoded = new TextEncoder().encode(JSON.stringify(body));
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    for (const byte of encoded) controller.enqueue(new Uint8Array([byte]));
    controller.close();
  } });
  assert.deepEqual(await client(async () => new Response(stream)).read(motionId), observed);
});

test("real HTTP state read sends zero bytes, refuses redirects and bounds headers/body", async () => {
  let mode: "success" | "redirect" | "headers" | "body" = "success";
  const requests: Array<{ url: string | undefined; method: string | undefined; bytes: number }> = [];
  const server = createServer((request, response) => {
    let bytes = 0;
    request.on("data", (chunk: Buffer) => { bytes += chunk.byteLength; });
    request.on("end", () => {
      requests.push({ url: request.url, method: request.method, bytes });
      if (mode === "success") { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(body)); }
      if (mode === "redirect") { response.writeHead(302, { location: "/PRIVATE" }); response.end(); }
      if (mode === "body") { response.writeHead(200, { "content-type": "application/json" }); response.write('{"motion_id":'); }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const reader = createVmsStateClient({ ...options, baseUrl: `http://127.0.0.1:${address.port}/prefix/`, requestTimeoutMs: 150 });
  try {
    assert.deepEqual(await reader.read(motionId), observed);
    mode = "redirect"; assert.deepEqual(await reader.read(motionId), transportFailure);
    mode = "headers"; assert.deepEqual(await reader.read(motionId), transportFailure);
    mode = "body"; assert.deepEqual(await reader.read(motionId), responseFailure);
    assert.deepEqual(requests, Array.from({ length: 4 }, () => ({ url: `/prefix/motions/${motionId}`, method: "GET", bytes: 0 })));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
