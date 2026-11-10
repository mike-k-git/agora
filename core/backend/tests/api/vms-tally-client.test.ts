import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { jwtVerify, SignJWT } from "jose";

import { createVmsTallyClient } from "../../src/modules/motions/vms-tally-client";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const key = Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
const motionId = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e", context = { motionId, frozenUnitCount: 2 };
const clock = new Date("2026-10-28T12:00:00Z");
const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-tally");
const names = ["200-failed", "200-no-quorum", "200-passed", "401-invalid-token", "401-no-header", "404-unknown-motion",
  "409-not-sealed", "500-no-decision", "500-no-roster-root", "500-root-mismatch", "500-signature"];
assert.deepEqual(readdirSync(directory).filter((n) => n.endsWith(".json")).sort(), names.map((n) => `${n}.json`));
function materialize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(materialize);
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (typeof object.$match === "string") {
      const result = object.$match.includes("130") ? "ab".repeat(65) : object.$match.includes("64") ? "ab".repeat(32) : "2026-10-28T10:00:00.123456Z";
      assert.match(result, new RegExp(object.$match)); return result;
    }
    return Object.fromEntries(Object.entries(object).map(([k, v]) => [k, materialize(v)]));
  }
  return value;
}
function fixture(name = "200-passed") {
  const f = JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8"));
  assert.equal(f.case, name); assert.equal(f.request.path, `/motions/${motionId}/tally`);
  assert.equal(f.response.status, Number(name.slice(0, 3)));
  return { ...f, response: { ...f.response, body: materialize(f.response.body) } };
}
function client(send: typeof fetch, options: Partial<Parameters<typeof createVmsTallyClient>[0]> = {}) {
  return createVmsTallyClient({ baseUrl: "http://vms:8000/", privateKeyBase64: key, requestTimeoutMs: 1000,
    now: () => clock, fetch: send, ...options });
}
const operator = (errorCode: string) => ({ kind: "operator", errorCode });

for (const name of names) test(`tally transport consumes actual fixture ${name} without verification authority`, async () => {
  const f = fixture(name); let calls = 0;
  const result = await client(async () => { calls++; return Response.json(f.response.body, { status: f.response.status }); }).read(context);
  assert.equal(calls, 1);
  assert.equal(result.kind === "parsed" ? "success" : result.kind, f.core);
  if (result.kind === "parsed") { assert.deepEqual(result.tally, f.response.body); assert.equal("verified" in result, false); }
  else assert.deepEqual(result, name === "409-not-sealed" ? { kind: "rejected", errorCode: "motion_not_sealed" } : operator("tally_upstream_failure"));
});

test("tally uses exact service claims, bodyless GET, trusted prefix, no cookies/cache/redirects", async () => {
  const result = await client(async (url, init) => {
    assert.equal(String(url), `https://vms.example/api/motions/${motionId}/tally`);
    assert.equal(init?.method, "GET"); assert.equal(init?.body, undefined);
    assert.equal(init?.redirect, "error"); assert.equal(init?.credentials, "omit"); assert.equal(init?.cache, "no-store");
    const headers = new Headers(init?.headers); assert.deepEqual([...headers.keys()], ["authorization"]);
    const { payload, protectedHeader } = await jwtVerify(headers.get("authorization")!.slice(7), publicKey, { currentDate: clock });
    assert.deepEqual(protectedHeader, { alg: "ES256", typ: "voting-service+jwt" });
    assert.deepEqual(payload, { iss: "core", sub: "core", aud: "open-seal", exp: Math.floor(clock.getTime() / 1000) + 240 });
    return Response.json(fixture().response.body);
  }, { baseUrl: "https://vms.example/api///" }).read(context);
  assert.equal(result.kind, "parsed");
});

test("tally rejects invalid context without signing/fetch and captures the distinct-unit bound", async () => {
  let calls = 0;
  const c = client(async () => { calls++; return Response.json(fixture().response.body); });
  for (const input of [{ ...context, motionId: "../x" }, { ...context, frozenUnitCount: -1 }, { ...context, frozenUnitCount: 1.5 },
    { ...context, frozenUnitCount: Infinity }, { ...context, frozenUnitCount: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.deepEqual(await c.read(input), operator("invalid_tally_context"));
  }
  assert.equal(calls, 0);
  const original = SignJWT.prototype.sign;
  const mutable = { ...context, frozenUnitCount: 0 };
  try {
    SignJWT.prototype.sign = function (...args) { mutable.motionId = "00000000-0000-4000-8000-000000000001"; mutable.frozenUnitCount = 100; return original.apply(this, args); };
    const result = await client(async (url) => {
      assert.equal(String(url), `http://vms:8000/motions/${motionId}/tally`); return Response.json(fixture().response.body);
    }).read(mutable);
    assert.deepEqual(result, operator("invalid_tally_response"), "mutating caller bound cannot authorize an oversized count");
  } finally { SignJWT.prototype.sign = original; }
});

test("tally constructor sanitizes URL/key errors and requires a bounded explicit budget", () => {
  for (const baseUrl of ["bad private text", "file:///private", "https://user:secret@vms/", "https://vms/?secret=1", "https://vms/#secret"]) {
    assert.throws(() => client(fetch, { baseUrl }), /^Error: Invalid VMS tally base URL$/u);
  }
  for (const requestTimeoutMs of [0, -1, 1.5, NaN, Infinity, 240000]) assert.throws(() => client(fetch, { requestTimeoutMs }), /Invalid VMS tally timeout/u);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const privateKeyBase64 of ["private broken key", Buffer.from(rsa.export({ type: "pkcs8", format: "pem" })).toString("base64")]) {
    assert.throws(() => client(fetch, { privateKeyBase64 }), /^Error: VMS tally requires an ES256 P-256 private key$/u);
  }
});

test("tally invalid/backwards/expired clock never fetches", async () => {
  for (const mode of ["invalid", "negative", "backwards", "expired"] as const) {
    let calls = 0, samples = 0;
    const c = client(async () => { calls++; return Response.json({}); }, { now: () => {
      samples++; return mode === "invalid" ? new Date(NaN) : mode === "negative" ? new Date(-1)
        : samples === 1 ? clock : new Date(clock.getTime() + (mode === "backwards" ? -1000 : 240000));
    } });
    assert.deepEqual(await c.read(context), operator("tally_signing_failure")); assert.equal(calls, 0);
  }
});

test("tally signing throw/stall stays bounded, sanitized and never fetches", async () => {
  const original = SignJWT.prototype.sign;
  try {
    for (const mode of ["throw", "stall"] as const) {
      SignJWT.prototype.sign = async () => { if (mode === "throw") throw new Error("private signing text"); return new Promise<string>(() => {}); };
      let calls = 0; const start = performance.now();
      assert.deepEqual(await client(async () => { calls++; return Response.json({}); }, { requestTimeoutMs: 25 }).read(context), operator("tally_signing_failure"));
      assert.equal(calls, 0); assert.ok(performance.now() - start < 1000);
    }
  } finally { SignJWT.prototype.sign = original; }
});

test("tally post-signing monotonic check refuses fetch even before the timer runs", async () => {
  let samples = 0, calls = 0;
  const c = client(async () => { calls++; return Response.json({}); }, { requestTimeoutMs: 25, now: () => {
    if (++samples === 2) { const until = performance.now() + 50; while (performance.now() < until) { /* block timer intentionally */ } }
    return clock;
  } });
  assert.deepEqual(await c.read(context), operator("tally_signing_failure")); assert.equal(calls, 0);
});

test("tally status-first failures never read stalled/error bodies or resend invalid_token", async () => {
  for (const status of [201, 204, 302, 401, 403, 404, 422, 429, 500, 503, 599]) {
    let calls = 0, reads = 0;
    const c = client(async () => { calls++; return new Response(status === 204 ? null : new ReadableStream({ pull() { reads++; return new Promise<void>(() => {}); } }), { status }); });
    const result = await c.read(context);
    assert.equal(calls, 1); assert.equal(result.kind, "operator");
    assert.deepEqual(result, operator([401, 403, 404, 422, 500, 503, 599].includes(status) ? "tally_upstream_failure" : "invalid_tally_response"));
    // A stream may prefetch one chunk; no reader is acquired by this client.
    assert.ok(reads <= 1);
  }
});

test("tally bounds 200/409 bodies, validates UTF-8/JSON and refuses undocumented 409", async () => {
  for (const status of [200, 409]) for (const body of [" ".repeat(16385), "not JSON", new Uint8Array([0xc3, 0x28])]) {
    assert.deepEqual(await client(async () => new Response(body, { status })).read(context), operator("tally_response_failure"));
  }
  for (const body of [{ detail: "wrong" }, { detail: "motion is not sealed", private: "text" }]) {
    assert.deepEqual(await client(async () => Response.json(body, { status: 409 })).read(context), operator("invalid_tally_response"));
  }
  const b = JSON.stringify(fixture().response.body);
  assert.equal((await client(async () => new Response(b + " ".repeat(16384 - Buffer.byteLength(b)))).read(context)).kind, "parsed");
  assert.deepEqual(await client(async () => new Response(b + " ".repeat(16385 - Buffer.byteLength(b)))).read(context), operator("tally_response_failure"),
    "oversized body is otherwise valid JSON, so this assertion actually guards the byte limit");
  const chunks = [new TextEncoder().encode(b), new TextEncoder().encode(" ".repeat(16385 - Buffer.byteLength(b)))];
  assert.deepEqual(await client(async () => new Response(new ReadableStream({ pull(controller) {
    const chunk = chunks.shift(); if (chunk) controller.enqueue(chunk); else controller.close();
  } }))).read(context), operator("tally_response_failure"));
  const malformed = Buffer.from(b.replace("2026-10-28", "PRIVATE_SENTINEL"));
  malformed[malformed.indexOf("PRIVATE_SENTINEL")] = 0xff;
  assert.deepEqual(await client(async () => new Response(malformed)).read(context), operator("tally_response_failure"));
});

test("tally headers and body share one total budget rather than resetting after headers", async () => {
  const result = await client(async () => {
    await delay(60);
    return new Response(new ReadableStream({ async start(controller) {
      await delay(70); try { controller.enqueue(new TextEncoder().encode(JSON.stringify(fixture().response.body))); controller.close(); } catch { /* already cancelled */ }
    } }));
  }, { requestTimeoutMs: 100 }).read(context);
  assert.deepEqual(result, operator("tally_response_failure"));
});

test("tally synchronous pauses at headers/body cannot return late parsed evidence", async () => {
  for (const stage of ["headers", "body"] as const) {
    const result = await client(async () => {
      const pause = () => { const until = performance.now() + 50; while (performance.now() < until) { /* block timer intentionally */ } };
      if (stage === "headers") pause();
      return new Response(new ReadableStream({ pull(controller) {
        if (stage === "body") pause();
        controller.enqueue(new TextEncoder().encode(JSON.stringify(fixture().response.body))); controller.close();
      } }, { highWaterMark: 0 }));
    }, { requestTimeoutMs: 25 }).read(context);
    assert.deepEqual(result, operator(stage === "headers" ? "tally_transport_failure" : "tally_response_failure"));
  }
});

test("tally fetch errors, ignored abort and late headers stay bounded with no retries", async () => {
  assert.deepEqual(await client(async () => { throw new Error("private transport text"); }).read(context), operator("tally_transport_failure"));
  let calls = 0, cancelled = false;
  const c = client(async () => { calls++; await delay(70); return new Response(new ReadableStream({ cancel() { cancelled = true; } })); }, { requestTimeoutMs: 25 });
  assert.deepEqual(await c.read(context), operator("tally_transport_failure")); assert.equal(calls, 1);
  await delay(90); assert.equal(cancelled, true);
});

test("tally stalled success/not-sealed bodies are bounded even if cancellation never settles", async () => {
  for (const status of [200, 409]) {
    const start = performance.now();
    assert.deepEqual(await client(async () => new Response(new ReadableStream({ pull: () => new Promise<void>(() => {}), cancel: () => new Promise<void>(() => {}) }), { status }), { requestTimeoutMs: 25 }).read(context), operator("tally_response_failure"));
    assert.ok(performance.now() - start < 1000);
  }
});

test("real tally HTTP preserves zero body bytes and refuses redirect without reaching its target", async () => {
  let calls = 0, redirected = 0;
  const server = createServer((req, res) => {
    if (req.url === "/target") { redirected++; res.end("{}"); return; }
    calls++; let bytes = 0; req.on("data", (b: Buffer) => { bytes += b.length; });
    req.on("end", () => {
      assert.equal(bytes, 0); assert.equal(req.method, "GET"); assert.equal(req.headers.cookie, undefined); assert.equal(req.headers["content-type"], undefined);
      assert.equal(req.url, `/motions/${motionId}/tally`);
      if (calls === 1) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(fixture().response.body)); }
      else { res.writeHead(302, { location: "/target" }); res.end(); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const c = client(fetch, { baseUrl: `http://127.0.0.1:${address.port}` });
    assert.equal((await c.read(context)).kind, "parsed"); assert.deepEqual(await c.read(context), operator("tally_transport_failure"));
    assert.equal(calls, 2); assert.equal(redirected, 0);
  } finally { server.closeAllConnections(); await new Promise<void>((r, reject) => server.close((e) => e ? reject(e) : r())); }
});

test("tally/result construction is restricted to explicit composition boundaries", () => {
  const source = resolve(__dirname, "../../src");
  function visit(path: string): string[] {
    return readdirSync(path, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() && entry.name !== "generated" ? visit(resolve(path, entry.name)) : entry.isFile() && entry.name.endsWith(".ts") ? [resolve(path, entry.name)] : []);
  }
  for (const file of visit(source)) {
    if (file.endsWith("/voting-application.ts") || file.endsWith("/vms-tally-client.ts") || file.endsWith("/decision-result-flow.ts") || file.endsWith("/scheduled-results.ts") || file.endsWith("/governance-routine.ts") || file.endsWith("/governance-owner.ts")) continue;
    assert.doesNotMatch(readFileSync(file, "utf8"), /vms-tally-client|createVmsTallyClient|decision-result-flow|createDecisionResultFlow|scheduled-results|createScheduledResultService|governance-routine|createGovernanceRoutine|governance-owner|createInactiveGovernanceOwner/u, file);
  }
});
