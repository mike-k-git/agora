import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { jwtVerify } from "jose";

import { createExportUnitBallotsClient } from "../../src/modules/auth/export-unit-ballots";

const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0/subjects-ballots");
const subject = "461a84f2-0b04-4ef1-8ecb-1978df7e911a";
const timestamp = "2026-11-06T10:00:00.123456Z";
const baseUrl = "http://vms:8000";
const now = new Date(timestamp);
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ format: "pem", type: "pkcs8" })).toString("base64");
const client = (send: typeof fetch, requestTimeoutMs = 2_000) =>
  createExportUnitBallotsClient({ baseUrl, privateKeyBase64, requestTimeoutMs, now: () => now, fetch: send });
const names = [
  "200-co-owner-voted", "200-erased", "200-no-ballot", "200-unknown-subject", "200-withdrawn",
  "401-erasure-token", "401-invalid-token", "401-no-header", "422-uppercase-subject-id",
];
type Fixture = {
  case: string;
  request: { method: string; path: string };
  response: { status: number; body: unknown };
  core: "success" | "operator";
};

assert.deepEqual(readdirSync(directory).filter((name) => /^\d{3}-.*\.json$/u.test(name)).sort(),
  names.map((name) => `${name}.json`).sort());

for (const name of names) test(`account export consumes VMS subject ballot fixture ${name}`, async () => {
  const fixture: Fixture = JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8"), (_key, value: unknown) => {
    if (value && typeof value === "object" && "$match" in value && typeof value.$match === "string") {
      assert.match(timestamp, new RegExp(value.$match));
      return timestamp;
    }
    return value;
  });
  assert.equal(fixture.case, name);
  assert.equal(fixture.request.method, "GET");
  assert.equal(fixture.response.status, Number(name.slice(0, 3)));
  const userId = fixture.request.path.split("/")[4]!;
  const calls: { url: string; init?: RequestInit }[] = [];
  const result = await client(async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(fixture.response.body, { status: fixture.response.status });
  })({ userId });
  if (name === "422-uppercase-subject-id") {
    assert.deepEqual(calls, []);
    assert.deepEqual(result, { kind: "operator" });
    return;
  }
  assert.equal(calls.length, 1);
  const { url, init } = calls[0]!;
  assert.equal(url, baseUrl + fixture.request.path);
  assert.equal(init?.method, fixture.request.method);
  assert.equal(init?.body, undefined);
  assert.equal(init?.redirect, "error");
  assert.equal(init?.credentials, "omit");
  assert.equal(init?.cache, "no-store");
  const token = new Headers(init?.headers).get("authorization")?.match(/^Bearer (.+)$/u)?.[1];
  assert.ok(token);
  const verified = await jwtVerify(token, publicKey, { algorithms: ["ES256"], issuer: "core",
    audience: "open-seal", currentDate: now });
  assert.deepEqual(verified.protectedHeader, { alg: "ES256", typ: "voting-service+jwt" });
  assert.deepEqual(verified.payload, { iss: "core", sub: "core", aud: "open-seal", exp: Math.floor(now.getTime() / 1_000) + 240 });
  assert.deepEqual(result, fixture.core === "success"
    ? { kind: "success", data: fixture.response.body }
    : { kind: "operator" });
});

test("export provider failure or malformed data cannot masquerade as an empty export", async () => {
  const row = { motion_id: subject, unit_id: subject, weight: "1.0000", choice: "yes", cast_at: timestamp };
  for (const response of [
    { status: 503, body: { unit_ballots: [] } },
    { status: 200, body: {} },
    { status: 200, body: { unit_ballots: [{ ...row, cast_at: null }] } },
    { status: 200, body: { unit_ballots: [{ ...row, weight: 1 }] } },
    { status: 200, body: { unit_ballots: [{ ...row, actor: subject }] } },
  ]) {
    assert.deepEqual(await client(async () => Response.json(response.body, { status: response.status }))({ userId: subject }), { kind: "operator" });
  }
  assert.deepEqual(await client(async () => {
    throw new Error("synthetic provider detail");
  })({ userId: subject }), { kind: "operator" });
});

test("export bounds an oversized or stalled response without returning partial ballots", async () => {
  const oversized = client(async () => new Response(new Uint8Array(8 * 1024 * 1024 + 1)));
  assert.deepEqual(await oversized({ userId: subject }), { kind: "operator" });

  let signal: AbortSignal | null | undefined;
  const stalled = client(async (_url, init) => {
    signal = init?.signal;
    return new Response(new ReadableStream({}));
  }, 100);
  assert.deepEqual(await stalled({ userId: subject }), { kind: "operator" });
  assert.equal(signal?.aborted, true);
});
