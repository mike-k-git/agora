import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { sanitizeRecoveryErrorCode } from "../../src/modules/delivery/recovery";
import { toSealDeliveryDiagnostic, type SealDeliveryDiagnostic, type SealFailureObservation } from "../../src/modules/motions/seal-delivery-diagnostics";
import { createVmsSealClient } from "../../src/modules/motions/vms-seal-client";

const motionId = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e", hash = "ab".repeat(32);
const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-seal");
const fixtureSchema = z.strictObject({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.strictObject({ method: z.literal("POST"), path: z.literal(`/motions/${motionId}/seal`), auth: z.enum(["service", "none", "service-unknown-key"]) }),
  response: z.strictObject({ status: z.number().int(), body: z.record(z.string(), z.unknown()) }),
  core: z.enum(["success", "retry", "reconcile", "operator"]),
});
const expected: Record<string, SealDeliveryDiagnostic | null> = {
  "200-replayed": null, "200-sealed": null,
  "401-invalid-token": { kind: "operator-required", errorCode: "http_401" },
  "401-no-header": { kind: "operator-required", errorCode: "http_401" },
  "404-unknown-motion": { kind: "operator-required", errorCode: "http_404" },
  "409-chain-mismatch": { kind: "operator-required", errorCode: "chain_commitment_mismatch" },
  "409-no-roster-commitment": { kind: "operator-required", errorCode: "no_roster_commitment" },
  "409-not-open": { kind: "reconcile-required", errorCode: "seal_reconcile" },
  "409-proof-row-mismatch": { kind: "operator-required", errorCode: "proof_commitment_mismatch" },
  "409-roster-diverged": { kind: "operator-required", errorCode: "roster_diverged_from_anchor" },
  "500-anchor-reverted": { kind: "operator-required", errorCode: "http_500" },
  "500-ballot-weight-disagrees": { kind: "operator-required", errorCode: "http_500" },
  "500-roster-weights-disagree": { kind: "operator-required", errorCode: "http_500" },
  "503-anchoring-incomplete": { kind: "documented-retry", errorCode: "anchoring_incomplete" },
  "503-chain-unavailable": { kind: "documented-retry", errorCode: "chain_unavailable" },
  "503-insufficient-funds": { kind: "documented-retry", errorCode: "anchor_insufficient_funds" },
  "503-lock": { kind: "documented-retry", errorCode: "lock_unavailable" },
};
assert.deepEqual(readdirSync(directory).filter((name) => /^\d{3}-.*\.json$/u.test(name)).sort(),
  Object.keys(expected).map((name) => `${name}.json`).sort(), "Consume the actual merged 17-case provider inventory");

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateKeyBase64 = Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
function client(send: typeof fetch) {
  return createVmsSealClient({ baseUrl: "http://vms:8000/", privateKeyBase64, requestTimeoutMs: 2_000, fetch: send });
}
async function observe(send: typeof fetch) {
  const c = client(send), prepared = await c.prepare(motionId);
  assert.equal(prepared.kind, "prepared");
  if (prepared.kind !== "prepared") throw new Error("Expected local preparation");
  return c.send(prepared.request);
}
const invalid = { kind: "operator-required", errorCode: "invalid_seal_response" };
function visible(observation: SealFailureObservation, diagnostic: SealDeliveryDiagnostic) {
  const before = structuredClone(observation);
  assert.deepEqual(toSealDeliveryDiagnostic(Object.freeze(observation)), diagnostic);
  assert.deepEqual(observation, before, "diagnostic mapping never rewrites the original observation");
  assert.equal(sanitizeRecoveryErrorCode(diagnostic.errorCode), diagnostic.errorCode);
}

for (const [name, diagnostic] of Object.entries(expected)) test(`SEAL diagnostic consumes actual provider ${name}`, async () => {
  const fixture = fixtureSchema.parse(JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8")));
  assert.equal(fixture.case, name); assert.equal(fixture.response.status, Number(name.slice(0, 3)));
  let body = fixture.response.body;
  if (fixture.core === "success") {
    const matcher = z.strictObject({ tx_hash: z.strictObject({ $match: z.literal("^[0-9a-f]{64}$") }) }).parse(body);
    assert.match(hash, new RegExp(matcher.tx_hash.$match)); body = { tx_hash: hash };
  }
  let sends = 0;
  const observation = await observe(async () => { sends++; return Response.json(body, { status: fixture.response.status }); });
  assert.equal(sends, 1);
  if (diagnostic === null) {
    assert.deepEqual(observation, { kind: "anchor-receipt", txHash: hash });
    return; // Receipts require separate fenced persistence and validated finalization.
  }
  assert.notEqual(observation.kind, "anchor-receipt");
  if (observation.kind === "anchor-receipt") throw new Error("Error response became a receipt");
  visible(observation, diagnostic);
});

test("SEAL transport diagnostics reuse recovery names without losing unknown remote effect", async () => {
  const secret = "private-ballot@example.test JWT-secret connection-password";
  const cases: Array<[typeof fetch, string]> = [
    [async () => { throw new Error(secret); }, "transport_failure"],
    [async () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(secret)); } })), "response_transport_failure"],
  ];
  for (const [send, errorCode] of cases) {
    const observation = await observe(send);
    assert.equal(observation.kind, "transport-unknown");
    const diagnostic = { kind: "transport-unknown" as const, errorCode };
    visible(observation, diagnostic);
    assert.equal(JSON.stringify(toSealDeliveryDiagnostic(observation)).includes(secret), false);
  }
});

test("all local no-send diagnostics remain local; mapping claims no attempt phase", () => {
  for (const errorCode of ["invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation",
    "seal_signing_failure", "seal_deadline_reached", "seal_credential_expired"] as const) {
    const observation = Object.freeze({ kind: "not-sent" as const, errorCode, phase: "dispatching", secret: "do-not-print" });
    visible(observation, { kind: "not-sent", errorCode });
    assert.equal(observation.phase, "dispatching");
    assert.deepEqual(Object.keys(toSealDeliveryDiagnostic(observation)).sort(), ["errorCode", "kind"]);
  }
});

test("unknown/private or cross-class codes cannot become retry, reconciliation or local no-send authority", () => {
  for (const kind of ["documented-retry", "transport-unknown", "reconcile-required", "operator-required", "not-sent"]) {
    for (const errorCode of ["private_account_name", "private@example.test", "http_500_private", "http_503", "__proto__", "constructor"]) {
      const input = Object.freeze({ kind, errorCode, receipt: "private-receipt", token: "private-token" }) as unknown as SealFailureObservation;
      assert.deepEqual(toSealDeliveryDiagnostic(input), invalid);
    }
  }
  for (const input of [
    { kind: "documented-retry", errorCode: "http_500" },
    { kind: "documented-retry", errorCode: "seal_reconcile" },
    { kind: "transport-unknown", errorCode: "lock_unavailable" },
    { kind: "reconcile-required", errorCode: "chain_unavailable" },
    { kind: "operator-required", errorCode: "chain_unavailable" },
    { kind: "not-sent", errorCode: "transport_failure" },
    { kind: "anchor-receipt", txHash: "private-receipt" },
    { kind: "private-unrecognized-kind", errorCode: "chain_unavailable" },
  ]) assert.deepEqual(toSealDeliveryDiagnostic(input as unknown as SealFailureObservation), invalid);
});

test("SEAL operator HTTP codes match status-first classification, not arbitrary safe-looking statuses", () => {
  for (const status of [401, 403, 404, 422, ...Array.from({ length: 100 }, (_, index) => 500 + index).filter((value) => value !== 503)]) {
    const errorCode = `http_${status}`;
    visible({ kind: "operator-required", errorCode }, { kind: "operator-required", errorCode });
  }
  for (const status of [0, 100, 200, 204, 301, 400, 409, 429, 503, 600, NaN, Infinity]) {
    assert.deepEqual(toSealDeliveryDiagnostic({ kind: "operator-required", errorCode: `http_${status}` }), invalid);
  }
  for (const errorCode of ["http_500\n", "http_500\r\n", "http_500\u2028", "http_500\u2029"]) {
    assert.deepEqual(toSealDeliveryDiagnostic({ kind: "operator-required", errorCode }), invalid);
  }
});

test("recognized SEAL diagnostics never forward private fields or infer a cause from a 500 body", () => {
  const observation = Object.freeze({ kind: "operator-required" as const, errorCode: "http_500",
    detail: "ballot_weight_disagrees", token: "private-token", txHash: "private-receipt", rpc: "https://user:secret@rpc/private" });
  visible(observation, { kind: "operator-required", errorCode: "http_500" });
  assert.deepEqual(Object.keys(toSealDeliveryDiagnostic(observation)).sort(), ["errorCode", "kind"]);
});

test("malformed upstream replies stay operator diagnostics, never fabricated retry observations", async () => {
  for (const [status, body] of [[200, {}], [409, { detail: "private-unknown" }], [503, { detail: "private-unknown" }]] as const) {
    const observation = await observe(async () => Response.json(body, { status }));
    assert.equal(observation.kind, "operator-required");
    visible(observation, invalid as SealDeliveryDiagnostic);
  }
});
