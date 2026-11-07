import assert from "node:assert/strict";
import { coreExample } from "./core-contract.ts";
import type { z } from "zod";
import test, { describe } from "node:test";
import { coreResultSchema, receiptUnitsSchema, RESULT_ERRORS } from "@/lib/schemas/motion-result";

const RESULT = coreExample("## GET /motions/:motionId/result") as Record<string, unknown>;
const UNITS = coreExample("## GET /motions/:motionId/receipt-units") as Record<string, unknown>;

const accepts = (schema: z.ZodType, value: unknown): void =>
  assert.ok(schema.safeParse(value).success);

const rejects = (schema: z.ZodType, value: unknown): void =>
  assert.equal(schema.safeParse(value).success, false);

describe("coreExample", () => {
  test("a heading that the doc does not hold throws", () => {
    assert.throws(() => coreExample("## GET /nowhere"), /heading not found/);
  });
  test("a section without a JSON block throws", () => {
    assert.throws(() => coreExample("## Failure mapping"), /no JSON block/);
  });
});

describe("Core's result example", () => {
  test("parses, and the parse does not change a value", () => {
    const parsed = coreResultSchema.safeParse(RESULT);
    assert.ok(parsed.success);
    assert.deepEqual(parsed.data, RESULT);
  });

  test("the other two outcomes parse", () => {
    accepts(coreResultSchema, { ...RESULT, status: "CLOSED_NO", outcome: "failed" });
    accepts(coreResultSchema, {
      ...RESULT,
      status: "CANCELLED_NO_QUORUM",
      outcome: "no_quorum",
      quorumMet: false,
    });
  });

  const CHANGES: [string, Record<string, unknown>][] = [
    ["a status before the seal", { status: "SEAL_FAILED" }],
    ["an unknown outcome", { outcome: "abstain" }],
    ["a weight with three decimals", { tallyYes: "2.000" }],
    ["a weight with a leading zero", { tallyNo: "01.0000" }],
    ["a weight as a number", { eligibleWeight: 4 }],
    ["a weight of 22 characters", { tallyYes: "12345678901234567.0000" }],
    ["a ratio above 1", { quorumThreshold: "1.5000" }],
    ["a ratio of 7 characters", { quorumThreshold: "00.5000" }],
    ["a zero passing threshold", { passingThreshold: "0.0000" }],
    ["a quorum basis by weight", { quorumBasis: "weight" }],
    ["no eligible unit", { eligibleUnitCount: 0 }],
    ["a ballot count below zero", { ballotUnitCount: -1 }],
    ["a ballot count above the cap", { ballotUnitCount: 100001 }],
    ["a count that is not an integer", { eligibleUnitCount: 1.5 }],
    ["a hash in the anchor", { anchor: { status: "withheld", hash: "ab".repeat(32) } }],
    ["a verified anchor", { anchor: { status: "verified" } }],
  ];

  for (const [name, change] of CHANGES) {
    test(`rejects ${name}`, () => {
      rejects(coreResultSchema, { ...RESULT, ...change });
    });
  }

  test("rejects a key that Core does not send", () => {
    rejects(coreResultSchema, { ...RESULT, abstainWeight: "0.0000" });
  });

  test("rejects a missing key", () => {
    const { anchor: _anchor, ...without } = RESULT;
    rejects(coreResultSchema, without);
  });
});

describe("Core's receipt-units example", () => {
  test("parses, and the parse does not change a value", () => {
    const parsed = receiptUnitsSchema.safeParse(UNITS);
    assert.ok(parsed.success);
    assert.deepEqual(parsed.data, UNITS);
  });
  test("an empty list parses", () => {
    accepts(receiptUnitsSchema, { unitIds: [] });
  });

  const CHANGES: [string, Record<string, unknown>][] = [
    ["not a UUID", { unitIds: ["not-a-uuid"] }],
    ["a renamed key", { units: [] }],
    ["extra key", { unitIds: [], extra: true }],
    [
      "units above a cap",
      { unitIds: new Array(100001).fill("f6f3b924-aab8-4728-9127-94ab44066823") },
    ],
  ];

  for (const [name, change] of CHANGES) {
    test(`rejects ${name}`, () => {
      rejects(receiptUnitsSchema, change);
    });
  }
});

describe("RESULT_ERRORS", () => {
  const EXPECTED = [
    ["403 refused/access_refused", "accessRefused"],
    ["409 refused/result_pending", "resultPending"],
    ["409 refused/no_result", "noResult"],
    ["404 refused/no_receipt", "noReceipt"],
    ["503 operator/result_unavailable", "resultUnavailable"],
    ["503 operator/receipt_unavailable", "receiptUnavailable"],
  ];
  test("each of Core's six codes has its own failure", () => {
    for (const [key, failure] of EXPECTED) {
      assert.equal(RESULT_ERRORS[key], failure);
    }
    assert.equal(new Set(EXPECTED.map(([, failure]) => failure)).size, 6);
  });
  test("the ballot route's code is not a result code", () => {
    assert.equal(RESULT_ERRORS["503 operator/ballot_unavailable"], undefined);
  });
  test("a code with the wrong status is not a result code", () => {
    assert.equal(RESULT_ERRORS["404 refused/result_pending"], undefined);
  });
});
