import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { scaledDecisionDecimal } from "../../src/modules/motions/decision-crypto";
import { receiptUnitsSchema, resultSchema } from "../../src/modules/motions/result-receipt-service";

const directory = resolve(__dirname, "../fixtures/motion-result");
const cases = {
  passed: { outcome: "passed", status: "CLOSED_YES", quorumMet: true },
  failed: { outcome: "failed", status: "CLOSED_NO", quorumMet: true },
  "no-quorum": { outcome: "no_quorum", status: "CANCELLED_NO_QUORUM", quorumMet: false },
} as const;
const read = (name: string): unknown => JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8"));
function assertResultConsistency(input: unknown) {
  const value = resultSchema.parse(input);
  const yes = scaledDecisionDecimal(value.tallyYes), no = scaledDecisionDecimal(value.tallyNo);
  const total = yes + no;
  const quorumMet = BigInt(value.ballotUnitCount) * 10_000n
    >= scaledDecisionDecimal(value.quorumThreshold) * BigInt(value.eligibleUnitCount);
  const meetsThreshold = total > 0n
    && yes * 10_000n >= scaledDecisionDecimal(value.passingThreshold) * total;
  assert.ok(value.ballotUnitCount <= value.eligibleUnitCount);
  assert.equal(quorumMet, value.quorumMet);
  assert.equal(value.outcome, quorumMet ? (meetsThreshold ? "passed" : "failed") : "no_quorum");
  assert.equal(value.status, { passed: "CLOSED_YES", failed: "CLOSED_NO", no_quorum: "CANCELLED_NO_QUORUM" }[value.outcome]);
  return value;
}

test("Core consumer fixture inventory includes all results and receipt-unit discovery", () => {
  assert.deepEqual(readdirSync(directory).filter((name) => name.endsWith(".json")).sort(),
    ["failed.json", "no-quorum.json", "passed.json", "receipt-units.json"]);
});
for (const [name, expected] of Object.entries(cases)) {
  test(`portable ${name} result JSON matches the route schema and outcome`, () => {
    const value = assertResultConsistency(read(name));
    assert.equal(value.outcome, expected.outcome);
    assert.equal(value.status, expected.status);
    assert.equal(value.quorumMet, expected.quorumMet);
  });
}
test("portable receipt-unit discovery JSON matches the route schema and sorted distinct IDs", () => {
  const value = receiptUnitsSchema.parse(read("receipt-units"));
  assert.ok(value.unitIds.length > 0);
  assert.deepEqual(value.unitIds, [...new Set(value.unitIds)].sort());
});

const passed = resultSchema.parse(read("passed"));
for (const boundary of [
  { name: "half tie", tallyYes: "1.0000", tallyNo: "1.0000", passingThreshold: "0.5000", outcome: "passed", status: "CLOSED_YES" },
  { name: "decimal tie", tallyYes: "0.6000", tallyNo: "0.9000", passingThreshold: "0.4000", outcome: "passed", status: "CLOSED_YES" },
  { name: "one scaled unit below decimal tie", tallyYes: "0.5999", tallyNo: "0.9001", passingThreshold: "0.4000", outcome: "failed", status: "CLOSED_NO" },
  { name: "one scaled unit above decimal tie", tallyYes: "0.6001", tallyNo: "0.8999", passingThreshold: "0.4000", outcome: "passed", status: "CLOSED_YES" },
] as const) {
  test(`result fixture assertions accept ${boundary.name} and reject its opposite outcome`, () => {
    const { name: _name, ...fields } = boundary;
    const fixture = { ...passed, ...fields, ballotUnitCount: 2 };
    assertResultConsistency(fixture);
    assert.throws(() => assertResultConsistency({ ...fixture,
      outcome: fixture.outcome === "passed" ? "failed" : "passed",
      status: fixture.status === "CLOSED_YES" ? "CLOSED_NO" : "CLOSED_YES",
    }));
  });
}
test("result fixture assertions retain the zero-total failure rule at zero quorum", () => {
  const fixture = { ...passed, tallyYes: "0.0000", tallyNo: "0.0000", ballotUnitCount: 0,
    quorumThreshold: "0.0000", outcome: "failed", status: "CLOSED_NO" };
  assertResultConsistency(fixture);
  assert.throws(() => assertResultConsistency({ ...fixture, outcome: "passed", status: "CLOSED_YES" }));
});
