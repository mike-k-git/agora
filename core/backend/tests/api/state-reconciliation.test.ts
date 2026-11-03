import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { parseVmsMotionState, prepareSealReconciliation } from "../../src/modules/motions/state-reconciliation";

const root = resolve(__dirname, "../../../../contracts/vms/0.5.0/motions-state");
const motionId = "b032b3e2-5ed0-4875-9b39-4fea2fa5c86e";
const context = { motionId, coreStatus: "SEAL_IN_PROGRESS", sealDue: true };
const schema = z.strictObject({
  $schema: z.literal("../case.schema.json"), case: z.string(), state: z.string(),
  request: z.strictObject({ method: z.literal("GET"), path: z.string(), auth: z.enum(["service", "none", "service-unknown-key"]) }),
  response: z.strictObject({ status: z.number().int(), body: z.record(z.string(), z.unknown()) }),
  core: z.enum(["success", "operator"]),
});
const files = readdirSync(root).filter((name) => /^[245][0-9][0-9]-.*\.json$/u.test(name)).sort();
assert.equal(files.length, 10);
const cases = files.map((name) => {
  const value = schema.parse(JSON.parse(readFileSync(resolve(root, name), "utf8")));
  assert.equal(value.case, name.slice(0, -5));
  assert.equal(value.request.path, `/motions/${motionId}`);
  assert.equal(Object.hasOwn(value.request, "body"), false);
  const body = { ...value.response.body };
  if (body.anchored_tx !== undefined && body.anchored_tx !== null) {
    const match = z.strictObject({ $match: z.string() }).parse(body.anchored_tx);
    const hash = "ab".repeat(32); assert.match(hash, new RegExp(match.$match)); body.anchored_tx = hash;
  }
  return { ...value, response: { ...value.response, body } };
});

for (const fixture of cases) test(`state consumer reads merged provider fixture ${fixture.case} directly`, () => {
  const parsed = parseVmsMotionState(motionId, fixture.response.status, fixture.response.body);
  assert.equal(parsed.kind === "observed" ? "success" : parsed.kind, fixture.core);
  const plan = prepareSealReconciliation(context, fixture.response.status, fixture.response.body);
  if (parsed.kind === "observed") {
    assert.deepEqual(parsed.state, fixture.response.body);
    assert.notEqual(parsed.state, fixture.response.body);
    assert.equal(plan.kind, "required");
    if (plan.kind !== "required") return;
    const expected: Record<string, string> = { anchoring: "resolve-existing-open", open: "review-due-seal",
      sealing: "reconcile-pending-seal", sealed: "validate-tally", cancelled: "reconcile-cancellation" };
    assert.equal(plan.requirement, expected[parsed.state.motion_status]);
    assert.deepEqual(plan.observation, fixture.response.body);
  } else assert.deepEqual(plan, { kind: "operator", errorCode: "state_upstream_failure" });
});

const body = { motion_id: motionId, motion_status: "open", anchored_tx: "ab".repeat(32), on_chain: null };
const invalid = { kind: "operator", errorCode: "invalid_state_response" };

test("state identity, exact shape and encodings fail closed without copying provider details", () => {
  for (const change of [
    { motion_id: randomUUID() }, { motion_id: "bad" }, { motion_status: "OPEN" }, { motion_status: "unknown" },
    { anchored_tx: "0x" + "ab".repeat(32) }, { anchored_tx: "AB".repeat(32) }, { anchored_tx: "ab".repeat(32) + "\n" },
    { anchored_tx: 0 }, { on_chain: "true" }, { on_chain: 0 }, { extra: "SECRET_PROVIDER" },
    { motion_status: undefined }, { on_chain: undefined }, { anchored_tx: undefined },
    { on_chain: true }, { on_chain: false },
  ]) assert.deepEqual(parseVmsMotionState(motionId, 200, { ...body, ...change }), invalid);
  for (const input of [null, [], "SECRET_PROVIDER", {}, true]) assert.deepEqual(parseVmsMotionState(motionId, 200, input), invalid);
  assert.deepEqual(parseVmsMotionState("bad", 200, body), { kind: "operator", errorCode: "invalid_state_context" });
});

test("all chain observations remain incomplete evidence; no anchor/hash alone completes or reopens Core", () => {
  for (const motion_status of ["anchoring", "sealing"]) for (const on_chain of [true, false, null]) for (const anchored_tx of [body.anchored_tx, null]) {
    const plan = prepareSealReconciliation(context, 200, { ...body, motion_status, on_chain, anchored_tx });
    assert.equal(plan.kind, "required");
    if (plan.kind === "required") assert.equal(plan.requirement, motion_status === "anchoring" ? "resolve-existing-open" : "reconcile-pending-seal");
  }
  for (const motion_status of ["sealed", "cancelled"]) for (const anchored_tx of [body.anchored_tx, null]) {
    const plan = prepareSealReconciliation(context, 200, { ...body, motion_status, anchored_tx });
    assert.equal(plan.kind, "required");
    if (plan.kind === "required") assert.equal(plan.requirement, motion_status === "sealed" ? "validate-tally" : "reconcile-cancellation");
  }
});

test("a stale or non-due Core context never yields a SEAL reconciliation plan", () => {
  for (const change of [{ sealDue: false }, { motionId: "bad" }, { coreStatus: "OPEN" }, { coreStatus: "PUBLISHED" },
    { coreStatus: "CANCELLED_BY_ADMIN" }, { coreStatus: "SEALED" }, { injected: "SECRET_PROVIDER" }]) {
    assert.deepEqual(prepareSealReconciliation({ ...context, ...change }, 200, body),
      { kind: "operator", errorCode: "invalid_seal_reconciliation_context" });
  }
});

test("error status precedes body parsing and unknown statuses never authorize replay", () => {
  for (const status of [401, 403, 404, 422, 500, 502, 503, 599]) for (const input of [null, "SECRET_PROVIDER", {}, body]) {
    assert.deepEqual(prepareSealReconciliation(context, status, input), { kind: "operator", errorCode: "state_upstream_failure" });
  }
  for (const status of [201, 204, 302, 400, 409, 429, 600, NaN]) assert.deepEqual(prepareSealReconciliation(context, status, body), invalid);
});
