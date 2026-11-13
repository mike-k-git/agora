import test from "node:test";
import assert from "node:assert/strict";

import type { CoreResult } from "@/lib/schemas/motion-result";
import { coreExample } from "./core-contract.ts";
import { resultRows, resultState } from "@/lib/motion-result-view";
import { ApiClientError } from "@/lib/api/client";

const RESULT = coreExample("## GET /motions/:motionId/result") as CoreResult;

test("each row is the string of Core's example", () => {
  for (const row of resultRows(RESULT)) assert.equal(row.value, String(RESULT[row.key]));
});

test("no abstain row and no hash row", () => {
  assert.deepEqual(
    resultRows(RESULT).map((row) => row.key),
    [
      "tallyYes",
      "tallyNo",
      "passingThreshold",
      "quorumThreshold",
      "eligibleWeight",
      "eligibleUnitCount",
      "ballotUnitCount",
    ],
  );
});

test("a weight past float precision stays exact", () => {
  const rows = resultRows({ ...RESULT, tallyYes: "9999999999999999.9999" });
  assert.equal(rows.find((row) => row.key === "tallyYes")?.value, "9999999999999999.9999");
});

test("a no_quorum result has its rows", () => {
  const rows = resultRows({
    ...RESULT,
    status: "CANCELLED_NO_QUORUM",
    outcome: "no_quorum",
    quorumMet: false,
  });
  assert.equal(rows.length, 7);
});

test("409 and 501 are states, the rest are errors", () => {
  assert.equal(resultState(new ApiClientError(409, "x")), "state");
  assert.equal(resultState(new ApiClientError(501, "x")), "state");
  assert.equal(resultState(new ApiClientError(503, "x")), "error");
  assert.equal(resultState(new Error("x")), "error");
});
