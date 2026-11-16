import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { jwtVerify } from "jose";
import { verifyReceiptProof } from "../../src/modules/motions/receipt-evidence";
import { createVmsReceiptClient } from "../../src/modules/motions/vms-receipt-client";
import { receiptVector } from "../helpers/receipt-vector";

const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(key.privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
const vector = receiptVector();
const target = { motionId: vector.receipt.motion_id, unitId: vector.receipt.unit_id };
const client = (fetch: typeof globalThis.fetch, requestTimeoutMs = 500) =>
  createVmsReceiptClient({ baseUrl: "http://vms.invalid/api/", privateKeyBase64, requestTimeoutMs, fetch });

// Expectations belong to the consumer: provider `core: rejected` also includes not-sealed.
const receiptCases = {
  "200-live-ballot": "receipt",
  "401-invalid-token": "unavailable",
  "401-no-header": "unavailable",
  "404-no-ballot": "missing",
  "404-unknown-motion": "unavailable",
  "404-withdrawn": "missing",
  "409-not-sealed": "unavailable",
  "500-no-decision": "unavailable",
  "500-no-roster-root": "unavailable",
  "500-root-mismatch": "unavailable",
  "500-signature": "unavailable",
} as const;
const receiptDirectory = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-receipt");
assert.deepEqual(readdirSync(receiptDirectory).filter((name) => name.endsWith(".json")).sort(),
  Object.keys(receiptCases).map((name) => `${name}.json`).sort());
function materialize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(materialize);
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (typeof object.$match === "string") {
      const result = "ab".repeat(object.$match.includes("130") ? 65 : 32);
      assert.match(result, new RegExp(object.$match));
      return result;
    }
    return Object.fromEntries(Object.entries(object).map(([key, child]) => [key, materialize(child)]));
  }
  return value;
}
for (const [name, expected] of Object.entries(receiptCases)) {
  test(`receipt transport consumes shared VMS case ${name}`, async () => {
    const fixture = JSON.parse(readFileSync(resolve(receiptDirectory, `${name}.json`), "utf8"));
    assert.equal(fixture.case, name);
    assert.equal(fixture.response.status, Number(name.slice(0, 3)));
    assert.equal(fixture.request.method, "GET");
    const [, motionId, , unitId] = fixture.request.path.split("/").slice(1);
    const body = materialize(fixture.response.body);
    let calls = 0;
    const result = await client(async (url) => {
      calls++;
      assert.equal(new URL(String(url)).pathname, `/api${fixture.request.path}`);
      return Response.json(body, { status: fixture.response.status });
    }).read({ motionId, unitId });
    assert.equal(calls, 1);
    assert.deepEqual(result, expected === "receipt" ? { kind: "receipt", receipt: body } : { kind: expected });
  });
}

test("receipt proof accepts browser consumer vector and rejects changed leaf, path, signature and decision", () => {
  const r = vector.receipt;
  assert.ok(verifyReceiptProof(r, vector.writer));
  for (const changed of [
    { choice: "no" as const }, { salt: "00".repeat(32) }, { unit_id: randomUUID() },
    { leaf_index: 0 }, { merkle_path: [...r.merkle_path, "00".repeat(32)] },
    { merkle_path: [] }, { tally_yes: "0.0000" },
    { signed_decision: { ...r.signed_decision, signature: "11".repeat(64) + "02" } },
  ]) {
    let valid = false;
    try { valid = verifyReceiptProof({ ...r, ...changed }, vector.writer); } catch { /* malformed proof */ }
    assert.equal(valid, false);
  }
  assert.equal(verifyReceiptProof(r, vector.contract), false);
});

test("receipt transport sends one service-authenticated GET with redirect refusal and no browser credential", async () => {
  let sends = 0;
  const transport = client(async (url, init) => {
    sends++;
    assert.equal(url, `http://vms.invalid/api/motions/${target.motionId}/receipt/${target.unitId}`);
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.cache, "no-store");
    const token = new Headers(init?.headers).get("authorization")!.slice(7);
    const { payload, protectedHeader } = await jwtVerify(token, key.publicKey, {
      algorithms: ["ES256"], issuer: "core", subject: "core", audience: "open-seal",
    });
    assert.equal(protectedHeader.typ, "voting-service+jwt");
    assert.equal(payload.sub, "core");
    return Response.json(vector.receipt);
  });
  assert.deepEqual(await transport.read(target), { kind: "receipt", receipt: vector.receipt });
  assert.equal(sends, 1);
});

test("receipt transport distinguishes only the exact missing-ballot 404 and bounds malformed responses", async () => {
  const cases = [
    [404, { detail: "unit never voted or withdrew", secret: "PRIVATE" }, "unavailable"],
    [200, { ...vector.receipt, extra: "PRIVATE" }, "unavailable"],
    [200, { ...vector.receipt, salt: "bad" }, "unavailable"],
    [200, "x".repeat(16_385), "unavailable"],
    [302, {}, "unavailable"], [401, {}, "unavailable"], [409, {}, "unavailable"], [500, {}, "unavailable"],
  ] as const;
  for (const [status, body, expected] of cases) {
    assert.deepEqual(await client(async () => Response.json(body, { status })).read(target), { kind: expected });
  }
});

test("receipt transport aborts stalled headers and body, and sanitizes connection failures", { timeout: 3_000 }, async () => {
  let signal: AbortSignal | null | undefined;
  const stalledHeaders = client(async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(() => {});
  }, 80);
  assert.deepEqual(await stalledHeaders.read(target), { kind: "unavailable" });
  assert.ok(signal?.aborted);
  let cancelled = false;
  const stalledBody = client(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from("{")); },
    cancel() { cancelled = true; },
  })), 80);
  assert.deepEqual(await stalledBody.read(target), { kind: "unavailable" });
  assert.ok(cancelled);
  assert.deepEqual(await client(async () => { throw new Error("PRIVATE"); }).read(target), { kind: "unavailable" });
});

test("receipt deadline covers signing and prevents a late send", { timeout: 3_000 }, async () => {
  const sign = crypto.subtle.sign;
  let signing = false;
  let sends = 0;
  const signature = Promise.withResolvers<ArrayBuffer>();
  crypto.subtle.sign = async () => {
    signing = true;
    return signature.promise;
  };
  try {
    const transport = client(async () => {
      sends++;
      return Response.json(vector.receipt);
    }, 100);
    assert.deepEqual(await transport.read(target), { kind: "unavailable" });
    assert.ok(signing);
    signature.resolve(new ArrayBuffer(64));
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(sends, 0);
  } finally {
    crypto.subtle.sign = sign;
  }
});
