import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { test } from "node:test";

import { createDecisionVerifier } from "../../src/modules/motions/decision-verifier";
import { InvalidDecisionEvidenceError, rebuildDecisionDigest } from "../../src/modules/motions/decision-crypto";
import { digestFields, fixture, resign, signDigest, testBlock, testContract, testWriter } from "../helpers/decision-verifier-fixture";

test("decision verifier binds frozen context, locally rebuilt digest, recovered signer and both same-block chain slots", async () => {
  const f = fixture(), result = await f.verifier.verify(f.context, f.tally);
  assert.equal(result.kind, "verified"); if (result.kind !== "verified") return;
  const evidence = f.verifier.inspect(result.handle);
  assert.equal(evidence.decisionDigest, f.tally.signed_decision.primitive);
  assert.deepEqual(evidence.chain, { chainId: 31337, contractAddress: testContract, writerAddress: testWriter,
    blockTag: "latest", blockNumber: testBlock.number, blockHash: testBlock.hash, blockTimestamp: testBlock.timestamp,
    verifiedAt: "2026-10-28T11:00:00.000Z" });
  assert.equal(evidence.tally.sealed_at, "2026-10-28T10:00:00.123456Z", "preserve unsigned timestamp precision, not JS Date rounding");
  assert.equal(evidence.anchorLink, "withheld");
  assert.deepEqual(f.requests.map((r) => r.method), ["eth_chainId", "eth_getBlockByNumber", "eth_call", "eth_call", "eth_call", "eth_getBlockByNumber"]);
  assert.deepEqual(f.requests[1]!.params, ["latest", false]);
  for (const call of f.requests.filter((r) => r.method === "eth_call")) {
    assert.equal(call.params[1], testBlock.number); assert.equal((call.params[0] as { to: string }).to, testContract);
  }
  assert.deepEqual(f.requests.at(-1)!.params, [testBlock.number, false]);
});

test("decision capability cannot be forged, cloned, transferred or mutated through inspection", async () => {
  const f = fixture(), result = await f.verifier.verify(f.context, f.tally); assert.equal(result.kind, "verified");
  if (result.kind !== "verified") return;
  const inspected = f.verifier.inspect(result.handle); inspected.tally.tally_yes = "999.0000"; inspected.chain.writerAddress = testContract;
  assert.equal(f.verifier.inspect(result.handle).tally.tally_yes, "2.5000");
  for (const fake of [{ kind: "verified-decision" }, structuredClone(result.handle), null, f.tally]) {
    assert.throws(() => f.verifier.inspect(fake), InvalidDecisionEvidenceError);
  }
  assert.throws(() => fixture().verifier.inspect(result.handle), InvalidDecisionEvidenceError);
  assert.deepEqual(Object.keys(result.handle), ["kind"]);
});

test("decision verifier captures caller context, tally and trusted configuration before awaiting RPC", async () => {
  const f = fixture(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const frozenTally = structuredClone(f.tally);
  const verifier = createDecisionVerifier({ ...f.options, fetch: async (url, init) => {
    entered.resolve(); await release.promise;
    return f.send(url, init);
  } });
  const run = verifier.verify(f.context, f.tally); await entered.promise;
  // The fake RPC fixture reads its own tally; mutate only caller fields that
  // cannot affect that fake's expected commitment to keep this race specific.
  f.context.sealTxHash = "44".repeat(32); f.context.units[0]!.weight = "100.0000";
  f.tally.sealed_at = "2026-10-28T12:00:00Z"; f.tally.leaf_count = 3;
  f.options.trusted.contractAddress = testWriter;
  release.resolve(); const result = await run; assert.equal(result.kind, "verified");
  if (result.kind === "verified") {
    const evidence = verifier.inspect(result.handle); assert.deepEqual(evidence.tally, frozenTally);
    assert.equal(evidence.context.units[0]!.weight, "2.5000"); assert.equal(evidence.chain.contractAddress, testContract);
  }
});

test("decision verifier refuses missing, duplicate, unsupported or oversized frozen context before RPC", async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => { f.context.units = []; },
    (f: ReturnType<typeof fixture>) => { f.context.units.push(f.context.units[0]!); },
    (f: ReturnType<typeof fixture>) => { f.context.units[0]!.weight = "0.0000"; },
    (f: ReturnType<typeof fixture>) => { f.context.units[0]!.weight = "1844674407370955.1616"; },
    (f: ReturnType<typeof fixture>) => { Object.assign(f.context, { quorumBasis: "weight" }); },
    (f: ReturnType<typeof fixture>) => { Object.assign(f.context, { rpcUrl: "http://response-selected.invalid" }); },
  ]) {
    const f = fixture(); mutate(f);
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "invalid_decision_context" });
    assert.equal(f.requests.length, 0);
  }
  const f = fixture({ maxFrozenUnits: 1 }); assert.equal((await f.verifier.verify(f.context, f.tally)).kind, "operator");
});

test("decision verifier refuses policy, SEAL receipt, motion and reconstructed roster mismatches before RPC", async () => {
  for (const patch of [{ anchored_tx: "44".repeat(32) }, { threshold: "0.6000" }, { quorum_threshold: "0.2500" },
    { quorum_basis: "weight" }, { roster_root: "55".repeat(32) }, { motion_id: "00000000-0000-4000-8000-000000000004" }]) {
    const f = fixture(); Object.assign(f.tally, patch);
    assert.equal((await f.verifier.verify(f.context, f.tally)).kind, "operator"); assert.equal(f.requests.length, 0);
  }
  const f = fixture(); f.context.units[0]!.weight = "2.6000";
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "decision_context_mismatch" });
  assert.equal(f.requests.length, 0, "a genuinely signed/anchored tally must not substitute its own roster for the frozen Core context");
});

test("decision verifier rebuilds rather than trusting a genuine signature over the supplied primitive", async () => {
  const f = fixture(); f.tally.tally_yes = "2.4000"; f.tally.tally_no = "1.1000";
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "decision_digest_mismatch" });
  assert.equal(f.requests.length, 0);
});

test("decision verifier rejects a correctly rebuilt digest with an old signature or a different signer", async () => {
  for (const attack of ["old-signature", "wrong-key"] as const) {
    const f = fixture(); f.tally.tally_yes = "2.4000"; f.tally.tally_no = "1.1000";
    f.tally.signed_decision.primitive = rebuildDecisionDigest(digestFields(f.tally));
    if (attack === "wrong-key") f.tally.signed_decision.signature = signDigest(f.tally.signed_decision.primitive, Buffer.from("00".repeat(31) + "02", "hex"));
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "decision_signature_mismatch" });
    assert.equal(f.requests.length, 0);
  }
});

test("decision verifier rejects incompatible versions, decimal aliases, uint64 overflow and missing unsigned fields", async () => {
  for (const patch of [{ tally_yes: "250.00" }, { tally_yes: "1844674407370955.1616" }, { leaf_count: 4 },
    { leaf_count: undefined }, { sealed_at: undefined }, { signed_decision: { preimage_version: 2, primitive: "11".repeat(32), signature: "22".repeat(65) } }]) {
    const f = fixture(); Object.assign(f.tally, patch);
    assert.equal((await f.verifier.verify(f.context, f.tally)).kind, "operator"); assert.equal(f.requests.length, 0);
  }
});

test("decision verifier checks exact headcount quorum, aggregate bounds and zero-denominator outcome", async () => {
  for (const patch of [{ quorum_met: false }, { outcome: "failed" }, { leaf_count: 0 }, { tally_yes: "100.0000" }]) {
    const f = fixture(); Object.assign(f.tally, patch); resign(f.tally);
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "decision_aggregate_inconsistent" });
  }
  for (const [threshold, outcome, quorum] of [["0.0000", "failed", true], ["0.5000", "no_quorum", false]] as const) {
    const f = fixture(); f.context.quorumThreshold = threshold; f.tally.quorum_threshold = threshold;
    const { rebuildFrozenDecisionRosterRoot } = await import("../../src/modules/motions/decision-crypto");
    f.tally.roster_root = rebuildFrozenDecisionRosterRoot(f.context);
    f.tally.tally_yes = "0.0000"; f.tally.tally_no = "0.0000"; f.tally.leaf_count = 0; f.tally.quorum_met = quorum; f.tally.outcome = outcome; resign(f.tally);
    assert.equal((await f.verifier.verify(f.context, f.tally)).kind, "verified");
  }
});

test("decision verifier does not pretend that unsigned timestamp/count are covered by the signature or arbitrate stored replay", async () => {
  const f = fixture(), digest = f.tally.signed_decision.primitive;
  f.tally.sealed_at = "2026-10-28T10:00:00.654321Z";
  assert.equal(rebuildDecisionDigest(digestFields(f.tally)), digest);
  const result = await f.verifier.verify(f.context, f.tally); assert.equal(result.kind, "verified");
  if (result.kind === "verified") assert.equal(f.verifier.inspect(result.handle).tally.sealed_at, f.tally.sealed_at);
  // The future immutable writer must compare ALL these retained values. No
  // existing-result read/overwrite or terminal transition exists in this slice.
});

test("decision verifier checks chain ID uncached for each verification and refuses a wrong chain before calls", async () => {
  const f = fixture(); await f.verifier.verify(f.context, f.tally); await f.verifier.verify(f.context, f.tally);
  assert.equal(f.requests.filter((r) => r.method === "eth_chainId").length, 2);
  f.changeRpc((r, value) => r.method === "eth_chainId" ? "0xa869" : value);
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "wrong_decision_chain" });
});

test("decision verifier refuses wrong on-chain writer, nonzero mismatched slots and inconsistent block identity", async () => {
  for (const fault of ["writer", "roster", "decision", "block"] as const) {
    const f = fixture(); let calls = 0;
    f.changeRpc((r, value) => {
      if (r.method === "eth_call") {
        const data = (r.params[0] as { data: string }).data;
        if (fault === "writer" && data === "0x453a2abc") return "0x" + "0".repeat(24) + testContract.slice(2);
        if (fault === "roster" && data.length > 10 && data.endsWith("0".repeat(64))) return "0x" + "56".repeat(32);
        if (fault === "decision" && data.length > 10 && data.endsWith("1".padStart(64, "0"))) return "0x" + "56".repeat(32);
      }
      if (fault === "block" && r.method === "eth_getBlockByNumber" && ++calls === 2) return { ...testBlock, hash: "0x" + "78".repeat(32) };
      return value;
    });
    const result = await f.verifier.verify(f.context, f.tally); assert.equal(result.kind, "operator", fault);
  }
});

test("decision verifier treats zero finalized Fuji slots as pending only under explicit pre-283 compatibility", async () => {
  for (const finalized of [false, true]) {
    const f = fixture({ trusted: { rpcUrl: "http://trusted-rpc.invalid", chainId: 43113, contractAddress: testContract,
      writerAddress: testWriter, fujiAcknowledgementsFinalized: finalized } });
    f.changeRpc((r, value) => r.method === "eth_chainId" ? "0xa869"
      : r.method === "eth_call" && (r.params[0] as { data: string }).data !== "0x453a2abc" ? "0x" + "0".repeat(64) : value);
    const result = await f.verifier.verify(f.context, f.tally); assert.equal(result.kind, finalized ? "operator" : "pending");
    assert.deepEqual(f.requests[1]!.params, ["finalized", false]);
  }
  const f = fixture(); f.changeRpc((r, value) => r.method === "eth_call" && (r.params[0] as { data: string }).data !== "0x453a2abc" ? "0x" + "0".repeat(64) : value);
  assert.equal((await f.verifier.verify(f.context, f.tally)).kind, "operator", "Anvil reset is not Fuji finality lag");
});

test("decision verifier required RPC exceptions stay unavailable and contain no raw URL/error or fabricated result", async () => {
  const secret = "private@example.test api-token RPC-body";
  const f = fixture({ fetch: async () => { throw new Error(secret); } });
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "unavailable", errorCode: "decision_rpc_unavailable" });
  await turn();
});

test("decision verifier configuration is trusted, explicit and bounded", () => {
  for (const requestTimeoutMs of [0, NaN, 120001]) assert.throws(() => fixture({ requestTimeoutMs }), /Invalid decision verification configuration/u);
  for (const maxFrozenUnits of [0, 100001, Infinity]) assert.throws(() => fixture({ maxFrozenUnits }), /Invalid decision verification capacity/u);
  for (const trusted of [{ rpcUrl: "http://user:secret@rpc.invalid", chainId: 31337 as const, contractAddress: testContract, writerAddress: testWriter },
    { rpcUrl: "http://rpc.invalid", chainId: 1 as 31337, contractAddress: testContract, writerAddress: testWriter }]) {
    assert.throws(() => fixture({ trusted }), /^Error: Invalid decision verification configuration$/u);
  }
});

test("decision verifier contains unexpected input access failures without raw exception leakage or RPC", async () => {
  const f = fixture();
  const hostile = Object.defineProperty({}, "motion_id", { enumerable: true, get() { throw new Error("private address token response"); } });
  assert.deepEqual(await f.verifier.verify(f.context, hostile), { kind: "operator", errorCode: "invalid_decision_tally" });
  assert.equal(f.requests.length, 0);
});

test("decision verifier retains accepted decimal spellings while comparing policy numerically", async () => {
  const f=fixture(); f.tally.tally_yes="02.5000"; f.tally.tally_no="01.0000";
  f.tally.threshold="00.5000"; f.tally.quorum_threshold="00.5000"; resign(f.tally);
  const result=await f.verifier.verify(f.context,f.tally); assert.equal(result.kind,"verified");
  if(result.kind==="verified") assert.equal(f.verifier.inspect(result.handle).tally.tally_yes,"02.5000");
});
