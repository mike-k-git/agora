import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import type { PrismaClient } from "../../src/generated/prisma/client";
import { createInactiveGovernanceOwner } from "../../src/modules/motions/governance-owner";

const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
const privateKeyBase64 = Buffer.from(key.export({ type: "pkcs8", format: "pem" })).toString("base64");
// Synthetic values exercise constructor relationships; no deployment profile.
function configuration() {
  return {
    vms: { baseUrl: "http://vms.invalid/", privateKeyBase64, openTimeoutMs: 100, sealTimeoutMs: 100, tallyTimeoutMs: 100 },
    chain: { rpcUrl: "http://rpc.invalid/?credential=synthetic-private-marker", chainId: 31337,
      contractAddress: "0x" + "12".repeat(20), writerAddress: "0x" + "34".repeat(20) },
    proof: { timeoutMs: 100, maxResponseBytes: 1_024 },
    capacity: { prepareOpenBatch: 1, openBatch: 1, closePage: 1, sealPage: 1, resultsPage: 1, maxFrozenUnits: 10 },
    delivery: { prepareOpenIntervalSeconds: 1, openIntervalSeconds: 1, openLeaseSeconds: 80, openMaxBackoffSeconds: 1,
      sealLeaseSeconds: 80, sealMinimumRemainingSeconds: 70, sealRetryGapSeconds: 1 },
    stopTimeoutMs: 100,
  };
}
const logger = { info() { assert.fail("inactive owner logged a pass"); }, error() { assert.fail("inactive owner logged a failure"); } };
const untouched = new Proxy({}, { get(_target, name) { assert.fail(`inactive owner touched Prisma: ${String(name)}`); } }) as PrismaClient;
const invalid = { message: "Invalid inactive governance configuration" };

test("governance owner builds actual private components but cannot start or use the shared pool", async () => {
  const input = configuration(), owner = createInactiveGovernanceOwner(untouched, input, logger);
  assert.equal(Object.isFrozen(owner), true);
  assert.deepEqual(Object.keys(owner).sort(), ["runOnce", "stop"]);
  input.vms.baseUrl = "http://changed.invalid/";
  input.capacity.openBatch = 0;
  for (const phase of Object.values(await owner.runOnce())) assert.equal(phase.kind, "not-run");
  assert.equal(await owner.stop(), "drained");
  for (const phase of Object.values(await owner.runOnce())) assert.equal(phase.kind, "not-run");
  assert.equal(await owner.stop(), "drained");
});

test("governance owner requires complete explicit configuration and rejects activation and test seams", () => {
  const missing = configuration() as Record<string, unknown>;
  delete missing.stopTimeoutMs;
  for (const input of [undefined, null, {}, missing,
    { ...configuration(), enabled: true }, { ...configuration(), services: {} },
    { ...configuration(), fetch: () => {} }, { ...configuration(), now: () => new Date() },
    { ...configuration(), vms: { ...configuration().vms, tallyBaseUrl: "http://other.invalid" } },
    { ...configuration(), chain: { ...configuration().chain, fujiAcknowledgementsFinalized: true } },
  ]) assert.throws(() => createInactiveGovernanceOwner(untouched, input, logger), invalid);
});

test("governance owner validates keys, trusted chain and coherent lease/capacity floors without leaking values", () => {
  const variants = [
    { vms: { ...configuration().vms, privateKeyBase64: "synthetic-private-marker" } },
    { vms: { ...configuration().vms, baseUrl: "http://user:synthetic-private-marker@vms.invalid" } },
    { vms: { ...configuration().vms, openTimeoutMs: 240_000 } },
    { vms: { ...configuration().vms, tallyTimeoutMs: 0 } },
    { chain: { ...configuration().chain, chainId: 1 } },
    { chain: { ...configuration().chain, contractAddress: "0x" + "00".repeat(20) } },
    { chain: { ...configuration().chain, writerAddress: "invalid" } },
    { chain: { ...configuration().chain, rpcUrl: "file:///synthetic-private-marker" } },
    { capacity: { ...configuration().capacity, resultsPage: 101 } },
    { proof: { ...configuration().proof, maxResponseBytes: 255 } },
    { delivery: { ...configuration().delivery, openLeaseSeconds: 70 } },
    { delivery: { ...configuration().delivery, sealMinimumRemainingSeconds: 65 } },
    { delivery: { ...configuration().delivery, sealLeaseSeconds: 70 } },
  ];
  for (const variant of variants) assert.throws(() => createInactiveGovernanceOwner(untouched, { ...configuration(), ...variant }, logger), invalid);
});

test("governance owner supports Fuji without enabling finalized-ack capability or RPC", async () => {
  const input = configuration();
  input.chain.chainId = 43113;
  const owner = createInactiveGovernanceOwner(untouched, input, logger);
  assert.equal((await owner.runOnce()).finalizeResults.kind, "not-run");
  assert.equal(await owner.stop(), "drained");
});

test("governance owner keeps every child disabled and exposes no scheduler or runtime loader", () => {
  const source = readFileSync(resolve(__dirname, "../../src/modules/motions/governance-owner.ts"), "utf8");
  assert.doesNotMatch(source, /enabled: true|process\.env|setInterval|\.start\(/u);
  assert.match(source, /fujiAcknowledgementsFinalized: false/u);
});
