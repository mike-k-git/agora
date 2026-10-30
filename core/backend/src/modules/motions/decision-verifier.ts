import { z } from "zod";

import { createDecisionChainReader, type DecisionChainEvidence, type DecisionChainResult, type TrustedDecisionChain } from "./decision-chain";
import { canonicalDecisionId, decisionDecimal, decisionHex, decisionRatio, InvalidDecisionEvidenceError,
  rebuildDecisionDigest, rebuildFrozenDecisionRosterRoot, recoverDecisionSigner, scaledDecisionDecimal } from "./decision-crypto";
import { parseVmsTallyRead, type ParsedVmsTally } from "./tally-read";

const baseContext = z.strictObject({
  motionId: canonicalDecisionId,
  sealTxHash: decisionHex,
  threshold: decisionRatio.refine((value) => /[1-9]/u.test(value)),
  quorumBasis: z.literal("headcount"), quorumThreshold: decisionRatio,
  units: z.array(z.strictObject({ unitId: canonicalDecisionId, weight: decisionDecimal })),
});
export type FrozenDecisionContext = z.infer<typeof baseContext>;
export interface VerifiedDecisionHandle { readonly kind: "verified-decision" }
export interface VerifiedDecisionEvidence {
  context: FrozenDecisionContext;
  tally: ParsedVmsTally;
  decisionDigest: string;
  rosterRoot: string;
  chain: DecisionChainEvidence;
  // Unsigned anchored_tx is internally bound to SEAL, NOT receipt/log-verified.
  // This slice never exposes it as a verified explorer hash/link.
  anchorLink: "withheld";
}
export type DecisionVerificationResult =
  | { kind: "verified"; handle: VerifiedDecisionHandle }
  | Exclude<DecisionChainResult, { kind: "matched" }>
  | { kind: "operator"; errorCode: "invalid_decision_context" | "invalid_decision_tally" | "decision_context_mismatch" | "decision_digest_mismatch" | "decision_signature_mismatch" | "decision_aggregate_inconsistent" };

/** Inactive Core consumer. The future repository must obtain context from locked
 * immutable evidence and recheck its exact fence at commit. This verifier has no
 * DB/status writer, discovery, HTTP route or runtime/configuration importer.
 */
export function createDecisionVerifier(options: {
  trusted: TrustedDecisionChain;
  requestTimeoutMs: number;
  maxResponseBytes: number;
  maxFrozenUnits: number;
  fetch?: typeof fetch;
  now?: () => Date;
}) {
  if (!Number.isSafeInteger(options.maxFrozenUnits) || options.maxFrozenUnits < 1 || options.maxFrozenUnits > 100_000) {
    throw new Error("Invalid decision verification capacity");
  }
  const contextSchema = baseContext.extend({ units: baseContext.shape.units.min(1).max(options.maxFrozenUnits) });
  const chain = createDecisionChainReader(options);
  const verified = new WeakMap<object, VerifiedDecisionEvidence>();

  return {
    async verify(contextInput: unknown, tallyInput: unknown): Promise<DecisionVerificationResult> {
      // Parse/clone EVERYTHING before RPC. Neither caller mutations during I/O
      // nor raw provider objects can mutate the capability's retained evidence.
      let context: FrozenDecisionContext;
      try {
        const parsed = contextSchema.safeParse(contextInput);
        if (!parsed.success) throw new InvalidDecisionEvidenceError();
        context = parsed.data;
        const units = new Set<string>();
        for (const unit of context.units) {
          if (units.has(unit.unitId) || scaledDecisionDecimal(unit.weight) === 0n) throw new InvalidDecisionEvidenceError();
          units.add(unit.unitId);
        }
      } catch { return { kind: "operator", errorCode: "invalid_decision_context" }; }
      let parsed: ReturnType<typeof parseVmsTallyRead>;
      try {
        parsed = parseVmsTallyRead({ motionId: context.motionId, frozenUnitCount: context.units.length }, 200, tallyInput);
      } catch { return { kind: "operator", errorCode: "invalid_decision_tally" }; }
      if (parsed.kind !== "parsed") return { kind: "operator", errorCode: "invalid_decision_tally" };
      const tally = parsed.tally;
      if (tally.anchored_tx !== context.sealTxHash || scaledDecisionDecimal(tally.threshold) !== scaledDecisionDecimal(context.threshold)
        || tally.quorum_basis !== context.quorumBasis || scaledDecisionDecimal(tally.quorum_threshold) !== scaledDecisionDecimal(context.quorumThreshold)) {
        return { kind: "operator", errorCode: "decision_context_mismatch" };
      }
      let digest: string, rosterRoot: string;
      try {
        rosterRoot = rebuildFrozenDecisionRosterRoot(context);
        if (rosterRoot !== tally.roster_root) return { kind: "operator", errorCode: "decision_context_mismatch" };
        const yes = scaledDecisionDecimal(tally.tally_yes), no = scaledDecisionDecimal(tally.tally_no);
        const total = yes + no;
        const frozenWeight = context.units.reduce((sum, unit) => sum + scaledDecisionDecimal(unit.weight), 0n);
        // These are aggregate consistency checks, not an independent secret-ballot
        // recount. leaf_count remains UNSIGNED even when arithmetic agrees.
        const quorumMet = BigInt(tally.leaf_count) * 10_000n >= scaledDecisionDecimal(context.quorumThreshold) * BigInt(context.units.length);
        const outcome = !quorumMet ? "no_quorum"
          : total > 0n && yes * 10_000n >= scaledDecisionDecimal(context.threshold) * total ? "passed" : "failed";
        if (total > frozenWeight || (tally.leaf_count === 0) !== (total === 0n)
          || quorumMet !== tally.quorum_met || outcome !== tally.outcome) {
          return { kind: "operator", errorCode: "decision_aggregate_inconsistent" };
        }
        digest = rebuildDecisionDigest({ motion_id: tally.motion_id,
          signed_decision: { preimage_version: tally.signed_decision.preimage_version },
          roster_root: tally.roster_root, sealed_root: tally.sealed_root, threshold: tally.threshold,
          quorum_basis: tally.quorum_basis, quorum_threshold: tally.quorum_threshold,
          tally_yes: tally.tally_yes, tally_no: tally.tally_no, quorum_met: tally.quorum_met, outcome: tally.outcome,
        });
      } catch { return { kind: "operator", errorCode: "invalid_decision_tally" }; }
      if (digest !== tally.signed_decision.primitive) return { kind: "operator", errorCode: "decision_digest_mismatch" };
      try {
        if (recoverDecisionSigner(digest, tally.signed_decision.signature) !== chain.writerAddress) {
          return { kind: "operator", errorCode: "decision_signature_mismatch" };
        }
      } catch { return { kind: "operator", errorCode: "decision_signature_mismatch" }; }
      const proof = await chain.read({ motionId: context.motionId, rosterRoot, decisionDigest: digest });
      if (proof.kind !== "matched") return proof;
      const handle: VerifiedDecisionHandle = Object.freeze({ kind: "verified-decision" });
      verified.set(handle, { context, tally, decisionDigest: digest, rosterRoot, chain: proof.evidence, anchorLink: "withheld" });
      return { kind: "verified", handle };
    },
    inspect(handle: unknown): VerifiedDecisionEvidence {
      const result = typeof handle === "object" && handle !== null ? verified.get(handle) : undefined;
      if (result === undefined) throw new InvalidDecisionEvidenceError();
      // No caller gets a mutable reference to the privately retained capability.
      return structuredClone(result);
    },
  };
}
