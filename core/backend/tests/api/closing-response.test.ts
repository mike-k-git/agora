import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { classifyClosingResponse, closingCommandRequest } from "../../src/modules/motions/closing-response";

const id = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e";
const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0");
const schema = z.object({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.object({ method: z.literal("POST"), path: z.string(), auth: z.enum(["service", "none", "service-unknown-key"]) }).strict(),
  response: z.object({ status: z.number().int(), body: z.union([z.null(), z.record(z.string(), z.unknown())]) }).strict(),
  core: z.enum(["success", "operator", "rejected", "retry", "reconcile"]),
}).strict();
const inventory = {
  cancel: ["204-cancelled-from-anchoring", "204-cancelled", "204-replayed", "401-invalid-token", "401-no-header",
    "404-unknown-motion", "409-sealing", "503-lock"],
  seal: ["200-replayed", "200-sealed", "401-invalid-token", "401-no-header", "404-unknown-motion",
    "409-chain-mismatch", "409-no-roster-commitment", "409-not-open", "409-proof-row-mismatch", "409-roster-diverged",
    "500-anchor-reverted", "500-ballot-weight-disagrees", "500-roster-weights-disagree", "503-anchoring-incomplete", "503-chain-unavailable",
    "503-insufficient-funds", "503-lock"],
};
const sealErrors: Record<string, string> = {
  "401-invalid-token": "http_401", "401-no-header": "http_401", "404-unknown-motion": "http_404",
  "409-chain-mismatch": "chain_commitment_mismatch", "409-no-roster-commitment": "no_roster_commitment",
  "409-not-open": "motion_not_open", "409-proof-row-mismatch": "proof_commitment_mismatch",
  "409-roster-diverged": "roster_diverged_from_anchor",
  "500-anchor-reverted": "http_500", "500-ballot-weight-disagrees": "http_500", "500-roster-weights-disagree": "http_500",
  "503-anchoring-incomplete": "anchoring_incomplete", "503-chain-unavailable": "chain_unavailable",
  "503-insufficient-funds": "anchor_insufficient_funds", "503-lock": "lock_unavailable",
};
for (const operation of ["cancel", "seal"] as const) {
  const path = resolve(directory, `motions-${operation}`);
  const files = readdirSync(path).filter((name) => /^\d{3}-.*\.json$/u.test(name)).sort();
  assert.deepEqual(files, inventory[operation].map((name) => `${name}.json`).sort(),
    "Consume the exact accepted provider inventory; review amendments, never silently skip or synthesize cases");
  for (const file of files) {
    const row = schema.parse(JSON.parse(readFileSync(resolve(path, file), "utf8")));
    assert.equal(row.case, file.slice(0, -5)); assert.equal(row.response.status, Number(file.slice(0, 3)));
    assert.equal(row.request.path, `/motions/${id}/${operation}`);
    test(`inactive ${operation.toUpperCase()} response matches shared provider case ${row.case}`, () => {
      assert.deepEqual(closingCommandRequest(operation, id), { method: row.request.method, path: row.request.path });
      let body = row.response.body;
      if (operation === "seal" && row.response.status === 200) {
        const receipt = z.strictObject({ tx_hash: z.strictObject({ $match: z.string() }) }).parse(body);
        assert.equal(receipt.tx_hash.$match, "^[0-9a-f]{64}$");
        body = { tx_hash: "ab".repeat(32) }; // Only the documented nondeterministic hash matcher.
      }
      const result = classifyClosingResponse(operation, row.response.status, body === null ? "" : JSON.stringify(body));
      assert.equal(result.kind, row.core);
      if (operation === "seal" && row.core !== "success") {
        assert.deepEqual(result, { kind: row.core, errorCode: sealErrors[row.case] });
      }
      if (row.case === "500-ballot-weight-disagrees") {
        assert.deepEqual(row.response, { status: 500, body: { detail: "ballot_weight_disagrees" } });
        assert.equal(row.core, "operator");
        assert.deepEqual(result, { kind: "operator", errorCode: "http_500" });
      }
      if (result.kind === "success") assert.deepEqual(result, operation === "seal"
        ? { kind: "success", operation, txHash: "ab".repeat(32) } : { kind: "success", operation });
      assert.equal("body" in closingCommandRequest(operation, id), false);
    });
  }
}

// Additional malformed/unknown-response regressions supplement the real cases.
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
