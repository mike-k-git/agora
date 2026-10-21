import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { classifyClosingResponse, closingCommandRequest } from "../../src/modules/motions/closing-response";

const id = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e";
const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-cancel");
const schema = z.object({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.object({ method: z.literal("POST"), path: z.literal(`/motions/${id}/cancel`), auth: z.enum(["service", "none", "service-unknown-key"]) }).strict(),
  response: z.object({ status: z.number().int(), body: z.union([z.null(), z.object({ detail: z.string() }).strict()]) }).strict(),
  core: z.enum(["success", "operator", "rejected", "retry"]),
}).strict();
const files = readdirSync(directory).filter((name) => /^\d{3}-.*\.json$/u.test(name)).sort();
assert.equal(files.length, 8, "Accepted CANCEL cases must not be replaced by synthetic copies");
for (const file of files) {
  const row = schema.parse(JSON.parse(readFileSync(resolve(directory, file), "utf8")));
  assert.equal(row.case, file.slice(0, -5)); assert.equal(row.response.status, Number(file.slice(0, 3)));
  test(`inactive CANCEL response matches shared provider case ${row.case}`, () => {
    assert.deepEqual(closingCommandRequest("cancel", id), { method: row.request.method, path: row.request.path });
    const result = classifyClosingResponse("cancel", row.response.status, row.response.body === null ? "" : JSON.stringify(row.response.body));
    assert.equal(result.kind, row.core);
    assert.equal("body" in closingCommandRequest("cancel", id), false);
  });
}

// SEAL response vectors below are consumer-owned, source/accepted-class derived.
// They do not replace the still-pending #212 provider fixtures or test a provider.
test("inactive SEAL success retains only an anchor receipt, never a result/outcome", () => {
  assert.deepEqual(closingCommandRequest("seal", id), { method: "POST", path: `/motions/${id}/seal` });
  assert.deepEqual(classifyClosingResponse("seal", 200, JSON.stringify({ tx_hash: "ab".repeat(32) })), { kind: "success", operation: "seal", txHash: "ab".repeat(32) });
  for (const body of ["", "null", "{}", '{"tx_hash":"AB"}', JSON.stringify({ tx_hash: "ab".repeat(32), outcome: "passed" })]) {
    assert.equal(classifyClosingResponse("seal", 200, body).kind, "operator");
  }
});

test("inactive SEAL separates lifecycle reconciliation, integrity stops and all documented 503s", () => {
  assert.deepEqual(classifyClosingResponse("seal", 409, JSON.stringify({ detail: "motion is not open" })), { kind: "reconcile", errorCode: "motion_not_open" });
  for (const detail of ["no_roster_commitment", "roster_diverged_from_anchor", "local commitment does not match on-chain commitment", "motion already has a proof row with a different commitment"]) {
    assert.equal(classifyClosingResponse("seal", 409, JSON.stringify({ detail })).kind, "operator");
  }
  for (const detail of ["chain_unavailable", "lock is not available", "anchoring did not complete, motion is in 'sealing'", "anchor wallet has insufficient funds, motion is in 'sealing'"]) {
    const text = JSON.stringify({ detail });
    assert.equal(classifyClosingResponse("seal", 503, text).kind, "retry");
    // OPEN's insufficient-funds-to-CANCEL interpretation must never leak here.
    assert.equal(classifyClosingResponse("cancel", 503, text).kind, detail === "lock is not available" ? "retry" : "operator");
  }
});

test("inactive closing response parser handles malformed/unknown errors without payload disclosure", () => {
  for (const operation of ["cancel", "seal"] as const) {
    for (const status of [401, 404, 500, 501, 502, 504, 599]) for (const body of ["", "not JSON", '{"detail":"sentinel-private-error"}']) {
      const result = classifyClosingResponse(operation, status, body);
      assert.deepEqual(result, { kind: "operator", errorCode: `http_${status}` });
      assert.equal(JSON.stringify(result).includes("sentinel"), false);
    }
    for (const status of [200, 201, 204, 302, 409, 503]) for (const body of ["null", "[]", "{", '{"detail":"unknown-private-error"}']) {
      assert.equal(classifyClosingResponse(operation, status, body).kind, "operator");
    }
    assert.throws(() => closingCommandRequest(operation, "../../other?token=private"));
  }
  assert.equal(classifyClosingResponse("cancel", 204, "null").kind, "operator");
  assert.equal(classifyClosingResponse("seal", 503, JSON.stringify({ detail: "anchor wallet has insufficient funds, motion is in 'anchoring'" })).kind, "operator");
});
