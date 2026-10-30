import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";

import type { PrismaClient } from "../../src/generated/prisma/client";
import { createDecisionFinalization } from "../../src/modules/motions/decision-finalization";
import { testContract, testWriter } from "../helpers/decision-verifier-fixture";

const verification = { trusted: { rpcUrl: "http://synthetic-rpc.invalid", chainId: 31337 as const,
  contractAddress: testContract, writerAddress: testWriter }, requestTimeoutMs: 100, maxResponseBytes: 4096, maxFrozenUnits: 10 };

test("decision finalization refuses invalid identities and forged authority before database or RPC access", async () => {
  const writer = createDecisionFinalization({} as PrismaClient, { verification: { ...verification,
    fetch: async () => { throw new Error("Unexpected RPC"); } } });
  assert.deepEqual(await writer.capture("not-a-motion"), { kind: "operator", errorCode: "invalid_decision_target" });
  assert.deepEqual(await writer.verify({ kind: "decision-capture" }, {}), { kind: "operator", errorCode: "invalid_decision_capture" });
  assert.deepEqual(await writer.commit({ kind: "decision-write", verified: true }), { kind: "operator", errorCode: "invalid_decision_write" });
  assert.throws(() => writer.inspectCapture({ kind: "decision-capture" }), /Invalid decision capture/);
});

test("decision finalization requires the actual bounded verifier and reviewed local timeout shape", () => {
  assert.throws(() => createDecisionFinalization({} as PrismaClient, { verification: { ...verification, maxFrozenUnits: 0 } }));
  assert.throws(() => createDecisionFinalization({} as PrismaClient, { verification,
    lifecycleTimeouts: { lockTimeoutMs: 100, statementTimeoutMs: 50 } }));
});

test("decision finalization remains absent from normal runtime composition", async () => {
  const index = await readFile(resolve(__dirname, "../../src/index.ts"), "utf8");
  assert.doesNotMatch(index, /decision-finalization|createDecisionFinalization|decision-result-flow|createDecisionResultFlow/);
});
