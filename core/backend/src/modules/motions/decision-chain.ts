import { performance } from "node:perf_hooks";
import { z } from "zod";

import { decisionHex, decisionSubjectWord } from "./decision-crypto";

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/u).transform((value) => value.toLowerCase())
  .refine((value) => value !== "0x" + "0".repeat(40));
const quantity = z.string().max(66).regex(/^0x(?:0|[1-9a-f][0-9a-f]*)$/u);
const hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/u).transform((value) => value.toLowerCase());
const blockSchema = z.object({ number: quantity, hash, timestamp: quantity });
const wordSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/u).transform((value) => value.toLowerCase());

export interface TrustedDecisionChain {
  rpcUrl: string;
  chainId: 31337 | 43113;
  contractAddress: string;
  writerAddress: string;
  // Default false. Set only after review of the DEPLOYED #283 provider, not just
  // because a branch or PR exists. Never take this from the tally/HTTP response.
  fujiAcknowledgementsFinalized?: boolean;
}
export interface DecisionChainEvidence {
  chainId: 31337 | 43113;
  contractAddress: string;
  writerAddress: string;
  blockTag: "latest" | "finalized";
  blockNumber: string;
  blockHash: string;
  blockTimestamp: string;
  verifiedAt: string;
}
export type DecisionChainResult =
  | { kind: "matched"; evidence: DecisionChainEvidence }
  | { kind: "pending"; errorCode: "anchor_not_final_yet" }
  | { kind: "unavailable"; errorCode: "decision_rpc_unavailable" }
  | { kind: "operator"; errorCode: "wrong_decision_chain" | "wrong_decision_writer" | "decision_commitment_mismatch" | "inconsistent_decision_block" | "invalid_decision_chain_evidence" };

class InvalidChainEvidence extends Error {}

/** Bounded, read-only trusted RPC proof. No cache/retry/explorer/provider-selected
 * authority, database access, signing, send, receipt-link claim or activation.
 */
export function createDecisionChainReader({ trusted, requestTimeoutMs, maxResponseBytes,
  fetch: send = fetch, now = () => new Date(),
}: {
  trusted: TrustedDecisionChain;
  requestTimeoutMs: number;
  maxResponseBytes: number;
  fetch?: typeof fetch;
  now?: () => Date;
}) {
  let rpcUrl: string;
  let contractAddress: string;
  let writerAddress: string;
  try {
    const url = new URL(trusted.rpcUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
    rpcUrl = url.href;
    contractAddress = address.parse(trusted.contractAddress);
    writerAddress = address.parse(trusted.writerAddress);
    if (![31337, 43113].includes(trusted.chainId)
      || trusted.fujiAcknowledgementsFinalized !== undefined && typeof trusted.fujiAcknowledgementsFinalized !== "boolean"
      || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 120_000
      || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 256 || maxResponseBytes > 1_048_576) throw new Error();
  } catch { throw new Error("Invalid decision verification configuration"); }
  const chainId = trusted.chainId;
  const finalizedAcknowledgements = trusted.fujiAcknowledgementsFinalized === true;
  const blockTag = chainId === 43113 ? "finalized" : "latest";

  return {
    writerAddress,
    async read(input: { motionId: string; rosterRoot: string; decisionDigest: string }): Promise<DecisionChainResult> {
      // Capture expected values before the first await; a caller cannot change
      // the checked slot/subject while requests are in progress.
      let subject: string, rosterRoot: string, decisionDigest: string;
      try {
        subject = decisionSubjectWord(input.motionId);
        rosterRoot = decisionHex.parse(input.rosterRoot);
        decisionDigest = decisionHex.parse(input.decisionDigest);
      } catch { return { kind: "operator", errorCode: "invalid_decision_chain_evidence" }; }
      const controller = new AbortController(), deadline = performance.now() + requestTimeoutMs;
      const expired = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("Decision RPC deadline")), { once: true });
      });
      void expired.catch(() => {});
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
      let sequence = 0;
      function checkBudget() {
        if (controller.signal.aborted || performance.now() >= deadline) throw new Error("Decision RPC deadline");
      }
      async function rpc(method: string, params: unknown[]): Promise<unknown> {
        checkBudget();
        const id = ++sequence;
        let response: Response | undefined;
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        try {
          const pending = send(rpcUrl, { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal: controller.signal,
            redirect: "error", credentials: "omit", cache: "no-store",
          }).then((received) => {
            if (controller.signal.aborted) void received.body?.cancel().catch(() => {});
            return received;
          });
          response = await Promise.race([pending, expired]);
          checkBudget();
          if (response.status !== 200 || response.body === null) throw new Error("Decision RPC unavailable");
          reader = response.body.getReader();
          let size = 0, text = "";
          const decoder = new TextDecoder("utf-8", { fatal: true });
          for (;;) {
            const chunk = await Promise.race([reader.read(), expired]);
            checkBudget();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > maxResponseBytes) throw new Error("Decision RPC unavailable");
            text += decoder.decode(chunk.value, { stream: true });
          }
          text += decoder.decode();
          const message: unknown = JSON.parse(text);
          const parsed = z.object({ jsonrpc: z.literal("2.0"), id: z.literal(id), result: z.unknown(), error: z.unknown().optional() }).safeParse(message);
          if (!parsed.success || parsed.data.error !== undefined || !Object.hasOwn(parsed.data, "result")) throw new Error("Decision RPC unavailable");
          checkBudget();
          return parsed.data.result;
        } finally {
          if (reader !== undefined) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
          else if (response !== undefined) void response.body?.cancel().catch(() => {});
        }
      }
      function parse<T>(schema: z.ZodType<T>, value: unknown): T {
        const result = schema.safeParse(value);
        if (!result.success) throw new InvalidChainEvidence();
        return result.data;
      }
      try {
        const observedChain = parse(quantity, await rpc("eth_chainId", []));
        if (BigInt(observedChain) !== BigInt(chainId)) return { kind: "operator", errorCode: "wrong_decision_chain" };
        // Resolve the trusted tag ONCE, then pin every call to the same number.
        const block = parse(blockSchema, await rpc("eth_getBlockByNumber", [blockTag, false]));
        const writerWord = parse(wordSchema, await rpc("eth_call", [{ to: contractAddress, data: "0x453a2abc" }, block.number]));
        if (!/^0x0{24}[0-9a-f]{40}$/u.test(writerWord)) throw new InvalidChainEvidence();
        if ("0x" + writerWord.slice(-40) !== writerAddress) return { kind: "operator", errorCode: "wrong_decision_writer" };
        const slot = (kind: "0" | "1") => rpc("eth_call", [{ to: contractAddress, data: "0x4a50fef1" + subject + kind.padStart(64, "0") }, block.number]);
        const roster = parse(wordSchema, await slot("0")).slice(2);
        const decision = parse(wordSchema, await slot("1")).slice(2);
        // Detect inconsistent/reset block observations rather than presenting a
        // set of number-pinned reads as an atomic snapshot by assertion alone.
        const repeated = parse(blockSchema, await rpc("eth_getBlockByNumber", [block.number, false]));
        if (repeated.number !== block.number || repeated.hash !== block.hash || repeated.timestamp !== block.timestamp) {
          return { kind: "operator", errorCode: "inconsistent_decision_block" };
        }
        const zero = "0".repeat(64);
        if (roster !== zero && roster !== rosterRoot || decision !== zero && decision !== decisionDigest) {
          return { kind: "operator", errorCode: "decision_commitment_mismatch" };
        }
        if (roster === zero || decision === zero) {
          return chainId === 43113 && !finalizedAcknowledgements
            ? { kind: "pending", errorCode: "anchor_not_final_yet" }
            : { kind: "operator", errorCode: "decision_commitment_mismatch" };
        }
        const time = now();
        if (!(time instanceof Date) || !Number.isFinite(time.getTime())) throw new InvalidChainEvidence();
        checkBudget();
        return { kind: "matched", evidence: { chainId, contractAddress, writerAddress, blockTag,
          blockNumber: block.number, blockHash: block.hash, blockTimestamp: block.timestamp, verifiedAt: time.toISOString() } };
      } catch (error) {
        return error instanceof InvalidChainEvidence
          ? { kind: "operator", errorCode: "invalid_decision_chain_evidence" }
          : { kind: "unavailable", errorCode: "decision_rpc_unavailable" };
      } finally { clearTimeout(timer); }
    },
  };
}
