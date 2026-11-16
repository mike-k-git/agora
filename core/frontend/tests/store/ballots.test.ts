import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { toScopedViewer } from "@/lib/auth/viewer";
import {
  authenticate,
  castCoreBallot,
  getMotion,
  listMotions,
  switchPanel,
  withdrawCoreBallot,
} from "@/lib/mock/store";
import { coreBallotFailure, coreBallotReceiptSchema, toBallotConfirmation } from "@/lib/schemas/ballot";

function signIn(email: string) {
  const identity = authenticate(email, "demo1234");
  assert.ok(identity, `${email} signs in`);
  return identity;
}

const resident = toScopedViewer(signIn("owner@agora.test"));
const open = listMotions(resident, "active").find((m) => m.status === "OPEN" && m.myBallots.length > 0);
assert.ok(open, "the seed has an open motion with a ballot for this resident");
const motionId = open.id;
const unitId = open.myBallots[0].unitId;

const choiceOfUnit = () =>
  getMotion(resident, motionId).myBallots.find((ballot) => ballot.unitId === unitId)?.choice;

describe("the demo's ballots answer as Core does", () => {
  test("a cast gives Core's exact receipt, which the same mapper reads", () => {
    const answer = castCoreBallot(resident, motionId, { unitId, choice: "no" });
    assert.equal(answer.status, 201);
    assert.ok(coreBallotReceiptSchema.safeParse(answer.body).success);
    assert.ok(toBallotConfirmation(answer.body, { motionId, unitId, choice: "no" }));
    assert.equal(choiceOfUnit(), "NO");
  });

  test("a withdrawal gives an empty 204 and takes the ballot out", () => {
    castCoreBallot(resident, motionId, { unitId, choice: "yes" });
    assert.deepEqual(withdrawCoreBallot(resident, motionId, unitId), { status: 204, body: null });
    assert.equal(choiceOfUnit(), null);
  });

  test("a unit the voter does not hold gets Core's refusal", () => {
    for (const answer of [
      castCoreBallot(resident, motionId, { unitId: "u-not-held", choice: "yes" }),
      withdrawCoreBallot(resident, motionId, "u-not-held"),
    ]) {
      assert.equal(answer.status, 403);
      assert.equal(coreBallotFailure(answer), "noAccess");
    }
  });

  test("an administrator standing alone gets the same refusal", () => {
    const admin = toScopedViewer(switchPanel(signIn("admin@agora.test"), "admin"));
    const answer = castCoreBallot(admin, motionId, { unitId, choice: "yes" });
    assert.equal(coreBallotFailure(answer), "noAccess");
  });

  test("a motion that is not open gets Core's refusal", () => {
    const past = listMotions(resident, "past")[0];
    assert.ok(past, "the seed has a past motion");
    const answer = castCoreBallot(resident, past.id, { unitId, choice: "yes" });
    assert.equal(answer.status, 409);
    assert.equal(coreBallotFailure(answer), "notOpen");
  });

  test("a motion nobody can see gets the access refusal, not an existence check", () => {
    const answer = castCoreBallot(resident, "m-no-such", { unitId, choice: "yes" });
    assert.equal(coreBallotFailure(answer), "noAccess");
  });
});
