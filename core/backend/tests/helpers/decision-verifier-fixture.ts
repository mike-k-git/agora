import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";

import { createDecisionVerifier, type FrozenDecisionContext } from "../../src/modules/motions/decision-verifier";
import { decisionSubjectWord, rebuildDecisionDigest, rebuildFrozenDecisionRosterRoot } from "../../src/modules/motions/decision-crypto";

export const publicTestKey = Buffer.from("00".repeat(31) + "01", "hex");
export const testWriter = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
export const testContract = "0x" + "12".repeat(20);
export const testBlock = { number: "0x2a", hash: "0x" + "34".repeat(32), timestamp: "0x65000000" };
export type RpcRequest = { jsonrpc: string; id: number; method: string; params: unknown[] };

export function digestFields(tally: ReturnType<typeof makeTally>) {
  const { motion_id, roster_root, sealed_root, threshold, quorum_basis, quorum_threshold, tally_yes, tally_no, quorum_met, outcome } = tally;
  return { motion_id, roster_root, sealed_root, threshold, quorum_basis, quorum_threshold, tally_yes, tally_no, quorum_met, outcome,
    signed_decision: { preimage_version: tally.signed_decision.preimage_version } };
}
export function signDigest(digest: string, key = publicTestKey): string {
  const envelope = keccak_256(Buffer.concat([Buffer.from("\x19Ethereum Signed Message:\n32"), Buffer.from(digest, "hex")]));
  const signed = secp256k1.sign(envelope, key, { prehash: false, format: "recovered" });
  return Buffer.concat([Buffer.from(signed.subarray(1)), Buffer.from([signed[0]! + 27])]).toString("hex");
}
export function makeContext(): FrozenDecisionContext {
  return { motionId: "a11ed189-d332-4163-8362-3e76ed33c249", sealTxHash: "ab".repeat(32),
    threshold: "0.5000", quorumBasis: "headcount", quorumThreshold: "0.5000", units: [
      { unitId: "00000000-0000-4000-8000-000000000001", weight: "2.5000" },
      { unitId: "00000000-0000-4000-8000-000000000002", weight: "1.0000" },
      { unitId: "00000000-0000-4000-8000-000000000003", weight: "1.0000" },
    ] };
}
export function makeTally(context: FrozenDecisionContext) {
  const tally = { motion_id: context.motionId, outcome: "passed" as "passed" | "failed" | "no_quorum",
    tally_yes: "2.5000", tally_no: "1.0000", quorum_met: true, sealed_root: "22".repeat(32),
    anchored_tx: context.sealTxHash, sealed_at: "2026-10-28T10:00:00.123456Z", leaf_count: 2,
    signed_decision: { primitive: "", signature: "", preimage_version: 1 },
    roster_root: rebuildFrozenDecisionRosterRoot(context), threshold: context.threshold,
    quorum_basis: "headcount" as "headcount" | "weight", quorum_threshold: context.quorumThreshold };
  resign(tally);
  return tally;
}
export function resign(tally: ReturnType<typeof makeTally>) {
  tally.signed_decision.primitive = rebuildDecisionDigest(digestFields(tally));
  tally.signed_decision.signature = signDigest(tally.signed_decision.primitive);
}

export function fixture(overrides: Partial<Parameters<typeof createDecisionVerifier>[0]> = {}) {
  const context = makeContext(), tally = makeTally(context), requests: RpcRequest[] = [];
  let change: ((request: RpcRequest, result: unknown) => unknown) | undefined;
  const send: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as RpcRequest; requests.push(request);
    let result: unknown;
    switch (request.method) {
      case "eth_chainId": result = "0x7a69"; break;
      case "eth_getBlockByNumber": result = testBlock; break;
      case "eth_call": {
        const target = request.params[0] as { to: string; data: string };
        if (target.data === "0x453a2abc") result = "0x" + "0".repeat(24) + testWriter.slice(2);
        else {
          const seal = target.data === "0x4a50fef1" + decisionSubjectWord(context.motionId) + "1".padStart(64, "0");
          result = "0x" + (seal ? tally.signed_decision.primitive : tally.roster_root);
        }
        break;
      }
      default: throw new Error("Unexpected RPC method");
    }
    return Response.json({ jsonrpc: "2.0", id: request.id, result: change ? change(request, result) : result });
  };
  const options: Parameters<typeof createDecisionVerifier>[0] = { trusted: { rpcUrl: "http://trusted-rpc.invalid/", chainId: 31337,
    contractAddress: testContract, writerAddress: testWriter }, requestTimeoutMs: 1000, maxResponseBytes: 4096,
    maxFrozenUnits: 100, now: () => new Date("2026-10-28T11:00:00.000Z"), fetch: send, ...overrides };
  const verifier = createDecisionVerifier(options);
  return { context, tally, requests, options, verifier, send,
    changeRpc(callback: typeof change) { change = callback; } };
}
