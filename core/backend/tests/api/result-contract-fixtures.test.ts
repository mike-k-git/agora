import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { receiptUnitsSchema, resultSchema } from "../../src/modules/motions/result-receipt-service";

const directory = resolve(__dirname, "../fixtures/motion-result");
const cases = {
  passed: { outcome: "passed", status: "CLOSED_YES", quorumMet: true },
  failed: { outcome: "failed", status: "CLOSED_NO", quorumMet: true },
  "no-quorum": { outcome: "no_quorum", status: "CANCELLED_NO_QUORUM", quorumMet: false },
} as const;
const read = (name: string): unknown => JSON.parse(readFileSync(resolve(directory, `${name}.json`), "utf8"));
test("Core consumer fixture inventory includes all results and receipt-unit discovery", () => {
  assert.deepEqual(readdirSync(directory).filter((name) => name.endsWith(".json")).sort(),
    ["failed.json", "no-quorum.json", "passed.json", "receipt-units.json"]);
});
for (const [name, expected] of Object.entries(cases)) {
  test(`portable ${name} result JSON matches the route schema and outcome`, () => {
    const value = resultSchema.parse(read(name));
    assert.equal(value.outcome, expected.outcome);
    assert.equal(value.status, expected.status);
    assert.equal(value.quorumMet, expected.quorumMet);
    assert.ok(value.ballotUnitCount <= value.eligibleUnitCount);
    assert.equal(value.ballotUnitCount / value.eligibleUnitCount >= Number(value.quorumThreshold), value.quorumMet);
    if (value.quorumMet) {
      assert.equal(Number(value.tallyYes) / (Number(value.tallyYes) + Number(value.tallyNo)) > Number(value.passingThreshold), value.outcome === "passed");
    }
  });
}
test("portable receipt-unit discovery JSON matches the route schema and sorted distinct IDs", () => {
  const value = receiptUnitsSchema.parse(read("receipt-units"));
  assert.ok(value.unitIds.length > 0);
  assert.deepEqual(value.unitIds, [...new Set(value.unitIds)].sort());
});
