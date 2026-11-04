import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  ballotCastBodySchema,
  ballotConfirmationSchema,
  ballotWithdrawBodySchema,
  coreBallotFailure,
  toBallotConfirmation,
} from "@/lib/schemas/ballot";

const MOTION = "11111111-1111-4111-8111-111111111111";
const UNIT = "22222222-2222-4222-8222-222222222222";
const LEAF = "a".repeat(64);
const target = { motionId: MOTION, unitId: UNIT, choice: "yes" as const };
const receipt = { motion_id: MOTION, unit_id: UNIT, choice: "yes", salt: "s".repeat(64), leaf_hash: LEAF };

describe("the ballot sent", () => {
  test("takes a unit and yes or no, and nothing else", () => {
    assert.ok(ballotCastBodySchema.safeParse({ unitId: UNIT, choice: "no" }).success);
    for (const body of [
      { unitId: UNIT, choice: "abstain" },
      { unitId: UNIT, choice: "YES" },
      { choice: "yes" },
      { unitId: UNIT },
      { unitId: "../units", choice: "yes" },
      { unitId: UNIT, choice: "yes", panel: "admin" },
    ]) {
      assert.equal(ballotCastBodySchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });
});


describe("the withdrawal sent", () => {
  test("takes a unit and nothing else", () => {
    assert.ok(ballotWithdrawBodySchema.safeParse({ unitId: UNIT }).success);
    for (const body of [{}, { unitId: "a/b" }, { unitId: UNIT, choice: "yes" }]) {
      assert.equal(ballotWithdrawBodySchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });
});


describe("the receipt from Core", () => {
  test("becomes a confirmation without the salt", () => {
    const confirmation = toBallotConfirmation(receipt, target);
    assert.deepEqual(confirmation, { motionId: MOTION, unitId: UNIT, choice: "yes", leafHash: LEAF });
    assert.doesNotMatch(JSON.stringify(confirmation), /salt|sss/);
  });

  test("reads ids the way Core stores them", () => {
    const upper = { ...target, unitId: UNIT.toUpperCase() };
    assert.ok(toBallotConfirmation(receipt, upper));
  });

  test("proves nothing when it is not for exactly what was asked", () => {
    const other = "33333333-3333-4333-8333-333333333333";
    for (const body of [
      { ...receipt, motion_id: other },
      { ...receipt, unit_id: other },
      { ...receipt, choice: "no" },
      { ...receipt, extra: 1 },
      { ...receipt, leaf_hash: "not-hex" },
      { motion_id: MOTION, unit_id: UNIT, choice: "yes", leaf_hash: LEAF },
      {},
      null,
    ]) {
      assert.equal(toBallotConfirmation(body, target), null, JSON.stringify(body));
    }
  });

  test("the browser's confirmation refuses a salt", () => {
    const confirmation = { motionId: MOTION, unitId: UNIT, choice: "yes", leafHash: LEAF };
    assert.ok(ballotConfirmationSchema.safeParse(confirmation).success);
    assert.equal(ballotConfirmationSchema.safeParse({ ...confirmation, salt: "x" }).success, false);
  });
});


describe("Core's refusals", () => {
  const error = (outcome: string, errorCode: string) => ({ outcome, errorCode });

  test("name the failure for each answer in the contract", () => {
    const cases = [
      [400, { detail: "bad" }, "invalid"],
      [401, { detail: "no" }, "signIn"],
      [403, error("refused", "access_refused"), "noAccess"],
      [409, error("refused", "motion_unavailable"), "notOpen"],
      [409, error("refused", "deadline_reached"), "notOpen"],
      [409, error("rejected", "motion_not_open"), "notOpen"],
      [503, error("retry", "lock_unavailable"), "locked"],
      [503, error("operator", "ballot_unavailable"), "unavailable"],
      [502, error("unknown", "ballot_outcome_unknown"), "unknown"],
    ] as const;
    for (const [status, body, failure] of cases) {
      assert.equal(coreBallotFailure({ status, body }), failure, `${status} ${JSON.stringify(body)}`);
    }
  });

  test("count as unknown outside the contract, because nothing proves the write failed", () => {
    for (const answer of [
      { status: 500, body: { detail: "boom" } },
      { status: 503, body: null },
      { status: 503, body: error("retry", "motion_not_open") },
      { status: 403, body: "<html>" },
      { status: 404, body: { detail: "No such thing." } },
      { status: 202, body: {} },
      { status: 403, body: { ...error("refused", "access_refused"), extra: 1 } },
    ]) {
      assert.equal(coreBallotFailure(answer), "unknown", JSON.stringify(answer));
    }
  });
});
