import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { parseVmsTallyRead } from "../../src/modules/motions/tally-read";

const directory = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-tally");
const motionId = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e";
const context = { motionId, frozenUnitCount: 2 };
const invalid = { kind: "operator", errorCode: "invalid_tally_response" };
const caseSchema = z.strictObject({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.strictObject({ method: z.literal("GET"), path: z.string(), auth: z.enum(["service", "none", "service-unknown-key"]) }),
  response: z.strictObject({ status: z.number().int(), body: z.record(z.string(), z.unknown()) }),
  core: z.enum(["success", "rejected", "operator"]),
});
const successCases = ["200-passed", "200-failed", "200-no-quorum"];
const errorCases = ["401-no-header", "401-invalid-token", "404-unknown-motion", "409-not-sealed",
  "500-no-decision", "500-no-roster-root", "500-signature", "500-root-mismatch"];
const caseNames = [...successCases, ...errorCases].sort();
assert.deepEqual(readdirSync(directory).filter((name) => /^[1-5][0-9][0-9]-.*\.json$/u.test(name)).sort(),
  caseNames.map((name) => `${name}.json`),
  "Requires the reviewed #255 tally amendment (11 cases): compose/rebase onto it; do not synthesize or skip missing fixtures");

type Fixture = z.infer<typeof caseSchema>;
function fixture(name: string): Fixture {
  const value = caseSchema.parse(JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8")));
  assert.equal(value.case, name);
  assert.equal(value.response.status, Number(name.slice(0, 3)));
  assert.equal(value.request.path, `/motions/${motionId}/tally`);
  return value;
}
function materialize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(materialize);
  if (value !== null && typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (typeof object.$match === "string") {
      const result = object.$match.includes("130") ? "ab".repeat(65)
        : object.$match.includes("64") ? "ab".repeat(32) : "2026-10-24T10:00:00.123456Z";
      assert.match(result, new RegExp(object.$match));
      return result;
    }
    return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, materialize(item)]));
  }
  return value;
}
// Read actual #255 success counts unchanged. Materialize only documented string
// proof/time matchers; never add/default/coerce a provider count or error detail.
function providerBody(name = "200-passed"): Record<string, unknown> {
  const body = materialize(fixture(name).response.body) as Record<string, unknown>;
  assert.equal(Object.hasOwn(body, "leaf_count"), true);
  return body;
}

for (const name of successCases) {
  test(`Core consumes shared tally ${name} with exact count, decimals and proof metadata without verifying a decision`, () => {
    const input = fixture(name);
    const body = providerBody(name);
    const result = parseVmsTallyRead(context, 200, body);
    assert.equal(result.kind === "parsed" ? "success" : result.kind, input.core);
    if (result.kind !== "parsed") return;
    assert.deepEqual(result.tally, body);
    assert.equal(result.tally.leaf_count, name === "200-no-quorum" ? 0 : 1);
    assert.equal(result.tally.tally_yes, body.tally_yes);
    assert.equal(result.tally.sealed_at, "2026-10-24T10:00:00.123456Z");
    assert.notEqual(result.tally, body, "the parser must not return the input object by reference");
  });
  test(`shared tally ${name}: deleting leaf_count is refused, not silently assumed or fabricated`, () => {
    const body = providerBody(name);
    delete body.leaf_count;
    assert.deepEqual(parseVmsTallyRead(context, 200, body), invalid);
  });
}

for (const name of errorCases) {
  test(`Core consumes shared tally ${name} with its accepted class`, () => {
    const input = fixture(name);
    const result = parseVmsTallyRead(context, input.response.status, input.response.body);
    assert.equal(result.kind, input.core);
    assert.deepEqual(result, name === "409-not-sealed"
      ? { kind: "rejected", errorCode: "motion_not_sealed" }
      : { kind: "operator", errorCode: "tally_upstream_failure" });
  });
}

test("count boundary rejects missing/null/coerced/negative/fractional/unsafe numbers", () => {
  const original = providerBody();
  for (const leaf_count of [undefined, null, "1", true, false, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 1n, {}, []]) {
    assert.deepEqual(parseVmsTallyRead(context, 200, { ...original, leaf_count }), invalid);
  }
});

test("zero is explicit and allowed; a count cannot exceed DISTINCT frozen units", () => {
  assert.equal(parseVmsTallyRead(context, 200, providerBody("200-no-quorum")).kind, "parsed");
  const body = providerBody();
  assert.equal(parseVmsTallyRead(context, 200, { ...body, leaf_count: 2 }).kind, "parsed");
  assert.deepEqual(parseVmsTallyRead(context, 200, { ...body, leaf_count: 3 }), invalid);
  assert.equal(parseVmsTallyRead({ motionId, frozenUnitCount: 5001 }, 200, { ...body, leaf_count: 5001 }).kind, "parsed", "no hard-coded publication capacity cap");
});

test("decimal weights remain strings; they are never summed or reinterpreted as a unit count", () => {
  const body = { ...providerBody(), tally_yes: "9007199254740993.0000", leaf_count: 1 };
  const result = parseVmsTallyRead(context, 200, body);
  assert.equal(result.kind, "parsed");
  if (result.kind === "parsed") assert.equal(result.tally.tally_yes, body.tally_yes);
  for (const value of [1, "1", "1.0", "1e0", "-1.0000", "NaN", null, " 1.0000"]) {
    assert.deepEqual(parseVmsTallyRead(context, 200, { ...body, tally_yes: value }), invalid);
  }
});

test("wrong motion, malformed proof fields, unsupported version and extra fields fail closed", () => {
  const body = providerBody();
  for (const change of [
    { motion_id: randomUUID() }, { motion_id: "invalid" }, { anchored_tx: null },
    { sealed_root: "0x" + "ab".repeat(32) }, { roster_root: "AB".repeat(32) },
    { sealed_at: "2026-02-30T10:00:00Z" }, { quorum_met: 1 },
    { threshold: "0.0000" }, { threshold: "1.0001" }, { quorum_threshold: "-0.0001" },
    { outcome: "cancelled" }, { quorum_basis: "people" }, { myVote: "yes" },
    { signed_decision: { primitive: "ab".repeat(32), signature: "ab".repeat(65), preimage_version: 2 } },
    { signed_decision: { primitive: "ab".repeat(32), signature: "bad", preimage_version: 1 } },
  ]) assert.deepEqual(parseVmsTallyRead(context, 200, { ...body, ...change }), invalid);
});

test("bad trusted context is sanitized, with no unit count inferred from provider data", () => {
  for (const target of [
    { ...context, motionId: "bad" }, { ...context, frozenUnitCount: -1 },
    { ...context, frozenUnitCount: 1.5 }, { ...context, frozenUnitCount: Infinity },
    { ...context, frozenUnitCount: Number.MAX_SAFE_INTEGER + 1 },
  ]) assert.deepEqual(parseVmsTallyRead(target, 200, providerBody()), { kind: "operator", errorCode: "invalid_tally_context" });
});

test("shared root-mismatch and every 5xx stay operator-required even with malformed/non-JSON bodies", () => {
  const bodies = [fixture("500-root-mismatch").response.body, "private upstream text", null, {}, providerBody()];
  for (const status of [500, 502, 503, 599]) for (const body of bodies) {
    assert.deepEqual(parseVmsTallyRead(context, status, body), { kind: "operator", errorCode: "tally_upstream_failure" });
  }
});

test("unknown lifecycle errors/statuses never yield a tally, replay instruction or invented zero", () => {
  for (const status of [204, 201, 302, 400, 409, 429, 600, NaN]) {
    assert.deepEqual(parseVmsTallyRead(context, status, providerBody()), invalid);
  }
  for (const body of [null, [], "not JSON", { detail: "motion is not sealed", private: "secret" }]) {
    assert.deepEqual(parseVmsTallyRead(context, 409, body), invalid);
    assert.deepEqual(parseVmsTallyRead(context, 200, body), invalid);
  }
});

// API 0.5.0 recipe 1 permits leading zeroes; retain the provider spelling.
test("tally decimal strings accept leading zeroes without normalization", () => {
  for (const change of [
    { tally_yes: "02.5000", tally_no: "00.0000" },
    { threshold: "00.5000", quorum_threshold: "01.0000" },
  ]) {
    const body = { ...providerBody(), ...change };
    const result = parseVmsTallyRead(context, 200, body);
    assert.equal(result.kind, "parsed");
    if (result.kind === "parsed") assert.deepEqual(result.tally, body);
  }
  for (const threshold of ["00.0000", "01.0001", "02.0000"]) {
    assert.deepEqual(parseVmsTallyRead(context, 200, { ...providerBody(), threshold }), invalid);
  }
});
