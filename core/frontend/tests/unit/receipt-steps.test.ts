import type { Summary, Verdict } from "@/lib/receipt/verify";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { stepsOf } from "@/lib/receipt/steps";

const SUMMARY: Summary = {
  motion_id: randomUUID(),
  unit_id: randomUUID(),
  choice: "yes",
  weight: "1.0000",
  tally_yes: "1.0000",
  tally_no: "0.0000",
  outcome: "passed",
};

const stateList = (v: Verdict) => stepsOf(v).map((s) => s.state);

test("the order", () => {
  assert.deepEqual(
    stepsOf({ kind: "counted", summary: SUMMARY, txUrl: null }).map((s) => s.step),
    ["file", "ballot", "result", "chain"],
  );
});

test("counted", () => {
  assert.deepEqual(stateList({ kind: "counted", summary: SUMMARY, txUrl: null }), [
    "pass",
    "pass",
    "pass",
    "pass",
  ]);
});

test("not counted at file", () => {
  assert.deepEqual(stateList({ kind: "not_counted", failed: "file" }), [
    "fail",
    "not_run",
    "not_run",
    "not_run",
  ]);
});

test("not counted at ballot", () => {
  assert.deepEqual(stateList({ kind: "not_counted", failed: "ballot" }), [
    "pass",
    "fail",
    "not_run",
    "not_run",
  ]);
});

test("not counted at result", () => {
  assert.deepEqual(stateList({ kind: "not_counted", failed: "result" }), [
    "pass",
    "pass",
    "fail",
    "not_run",
  ]);
});

test("not counted at chain", () => {
  assert.deepEqual(stateList({ kind: "not_counted", failed: "chain" }), [
    "pass",
    "pass",
    "pass",
    "fail",
  ]);
});

test("unreachable", () => {
  assert.deepEqual(stateList({ kind: "unreachable" }), ["pass", "pass", "not_run", "not_run"]);
});

test("unknown deployment", () => {
  assert.deepEqual(stateList({ kind: "unknown_deployment" }), [
    "pass",
    "pass",
    "not_run",
    "not_run",
  ]);
});

test("unsupported version", () => {
  assert.deepEqual(stateList({ kind: "unsupported_version" }), [
    "not_run",
    "not_run",
    "not_run",
    "not_run",
  ]);
});
