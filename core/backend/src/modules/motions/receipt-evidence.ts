import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import {
  canonicalDecisionId, decisionHex, decisionRatio, rebuildDecisionDigest, recoverDecisionSigner,
} from "./decision-crypto";

export const exactWeight = z.string().max(21).regex(/^(?:0|[1-9][0-9]*)\.[0-9]{4}$/u);
export const exactRatio = decisionRatio.length(6);
export const outcome = z.enum(["passed", "failed", "no_quorum"]);
const count = z.number().int().min(0).max(100_000);
export const receiptSchema = z.strictObject({
  motion_id: canonicalDecisionId,
  unit_id: canonicalDecisionId,
  choice: z.enum(["yes", "no"]),
  weight: exactWeight,
  salt: decisionHex,
  leaf_index: count,
  leaf_count: count.min(1),
  merkle_path: z.array(decisionHex).max(17),
  signed_decision: z.strictObject({
    primitive: decisionHex,
    signature: z.string().regex(/^[0-9a-f]{130}$/u),
    preimage_version: z.literal(1),
  }),
  sealed_root: decisionHex,
  roster_root: decisionHex,
  threshold: exactRatio,
  quorum_basis: z.literal("headcount"),
  quorum_threshold: exactRatio,
  tally_yes: exactWeight,
  tally_no: exactWeight,
  quorum_met: z.boolean(),
  outcome,
});

const address = z.string().regex(/^0x[0-9a-f]{40}$/u).refine((value) => !/^0x0+$/u.test(value));
export const receiptProfileSchema = z.strictObject({
  chain_id: z.union([z.literal(31337), z.literal(43113)]),
  contract: address,
  writer: address,
});
export const receiptEnvelopeSchema = receiptProfileSchema.extend({
  receipt: receiptSchema,
  anchored_tx: decisionHex,
});
export type Receipt = z.infer<typeof receiptSchema>;
export type ReceiptProfile = z.infer<typeof receiptProfileSchema>;

const bytes = (value: string) => Buffer.from(value, "hex");

function inclusionRoot(receipt: Receipt): string | null {
  const { motion_id, unit_id, salt, choice, weight, merkle_path } = receipt;
  const commitment = sha256(Buffer.concat([Buffer.from(unit_id), bytes(salt)]));
  let leaf = sha256(Buffer.concat([Buffer.from([0]), Buffer.from(motion_id), commitment, Buffer.from(choice + weight)]));
  let index = receipt.leaf_index;
  let width = receipt.leaf_count;
  let consumed = 0;
  if (index >= width) return null;
  while (width > 1) {
    // API recipe 2 promotes an unpaired last node without consuming a sibling.
    if (index % 2 === 1 || index + 1 < width) {
      const sibling = merkle_path[consumed++];
      if (sibling === undefined) return null;
      const pair = index % 2 === 0 ? [leaf, bytes(sibling)] : [bytes(sibling), leaf];
      leaf = sha256(Buffer.concat([Buffer.from([1]), ...pair]));
    }
    index = Math.floor(index / 2);
    width = Math.ceil(width / 2);
  }
  return consumed === merkle_path.length ? Buffer.from(leaf).toString("hex") : null;
}

export function verifyReceiptProof(receipt: Receipt, writer: string): boolean {
  if (inclusionRoot(receipt) !== receipt.sealed_root) return false;
  const digest = rebuildDecisionDigest({
    motion_id: receipt.motion_id,
    signed_decision: { preimage_version: receipt.signed_decision.preimage_version },
    roster_root: receipt.roster_root, sealed_root: receipt.sealed_root,
    threshold: receipt.threshold, quorum_basis: receipt.quorum_basis, quorum_threshold: receipt.quorum_threshold,
    tally_yes: receipt.tally_yes, tally_no: receipt.tally_no, quorum_met: receipt.quorum_met, outcome: receipt.outcome,
  });
  return digest === receipt.signed_decision.primitive
    && recoverDecisionSigner(digest, receipt.signed_decision.signature) === writer;
}
