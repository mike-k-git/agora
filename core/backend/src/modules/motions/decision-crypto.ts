import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { z } from "zod";

export class InvalidDecisionEvidenceError extends Error {
  constructor() { super("Invalid decision evidence"); this.name = "InvalidDecisionEvidenceError"; }
}

export const decisionHex = z.string().regex(/^[0-9a-f]{64}$/u);
export const canonicalDecisionId = z.uuid().refine((id) => id === id.toLowerCase());
export const decisionDecimal = z.string().max(21).regex(/^(?:0|[1-9][0-9]*)\.[0-9]{4}$/u);
export const decisionRatio = z.string().regex(/^(?:0\.[0-9]{4}|1\.0000)$/u);

export function scaledDecisionDecimal(input: unknown): bigint {
  const parsed = decisionDecimal.safeParse(input);
  if (!parsed.success) throw new InvalidDecisionEvidenceError();
  const [whole, fraction] = parsed.data.split(".");
  const value = BigInt(whole!) * 10_000n + BigInt(fraction!);
  if (value > (1n << 64n) - 1n) throw new InvalidDecisionEvidenceError();
  return value;
}

const fieldsSchema = z.strictObject({
  motion_id: canonicalDecisionId,
  signed_decision: z.strictObject({ preimage_version: z.literal(1) }),
  roster_root: decisionHex, sealed_root: decisionHex,
  threshold: decisionRatio.refine((value) => value !== "0.0000"),
  quorum_basis: z.enum(["headcount", "weight"]), quorum_threshold: decisionRatio,
  tally_yes: decisionDecimal, tally_no: decisionDecimal,
  quorum_met: z.boolean(), outcome: z.enum(["passed", "failed", "no_quorum"]),
});
export type DecisionDigestFields = z.infer<typeof fieldsSchema>;

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const bytes = (value: string): Buffer => Buffer.from(value, "hex");
const word = (value: bigint): Buffer => bytes(value.toString(16).padStart(64, "0"));
const textWord = (value: string): Buffer => Buffer.concat([Buffer.from(value), Buffer.alloc(32 - Buffer.byteLength(value))]);
export const decisionSubjectWord = (motionId: string): string => {
  const parsed = canonicalDecisionId.safeParse(motionId);
  if (!parsed.success) throw new InvalidDecisionEvidenceError();
  return parsed.data.replaceAll("-", "") + "0".repeat(32);
};

/** API 0.5.0 recipe 1: twelve fixed ABI words, not packed encoding or JSON. */
export function encodeDecisionPreimage(input: unknown): Uint8Array {
  const parsed = fieldsSchema.safeParse(input);
  if (!parsed.success) throw new InvalidDecisionEvidenceError();
  const f = parsed.data;
  return Buffer.concat([
    bytes(decisionSubjectWord(f.motion_id)), word(1n), word(BigInt(f.signed_decision.preimage_version)),
    bytes(f.roster_root), bytes(f.sealed_root), word(scaledDecisionDecimal(f.threshold)),
    textWord(f.quorum_basis), word(scaledDecisionDecimal(f.quorum_threshold)),
    word(scaledDecisionDecimal(f.tally_yes)), word(scaledDecisionDecimal(f.tally_no)),
    word(f.quorum_met ? 1n : 0n), textWord(f.outcome),
  ]);
}

export function rebuildDecisionDigest(input: unknown): string {
  return hex(sha256(encodeDecisionPreimage(input)));
}

/** Recover only over the locally rebuilt digest. No auth/JWT key is involved. */
export function recoverDecisionSigner(digest: string, signature: string): string {
  if (!decisionHex.safeParse(digest).success || !/^[0-9a-f]{130}$/u.test(signature)) throw new InvalidDecisionEvidenceError();
  try {
    const raw = bytes(signature), v = raw[64]!;
    const recovery = v === 27 || v === 28 ? v - 27 : v;
    if (recovery !== 0 && recovery !== 1) throw new InvalidDecisionEvidenceError();
    const envelope = keccak_256(Buffer.concat([Buffer.from("\x19Ethereum Signed Message:\n32"), bytes(digest)]));
    const key = secp256k1.Signature.fromBytes(raw.subarray(0, 64), "compact")
      .addRecoveryBit(recovery).recoverPublicKey(envelope).toBytes(false);
    return "0x" + hex(keccak_256(key.subarray(1))).slice(-40);
  } catch { throw new InvalidDecisionEvidenceError(); }
}

export interface FrozenDecisionRoster {
  motionId: string;
  threshold: string;
  quorumBasis: "headcount";
  quorumThreshold: string;
  units: readonly { unitId: string; weight: string }[];
}

/** Caller validates the bounded frozen context; never use live memberships or
 * one leaf per co-owner. API recipe 3 sorts leaves once, then promotes odd nodes.
 */
export function rebuildFrozenDecisionRosterRoot(context: FrozenDecisionRoster): string {
  if (!canonicalDecisionId.safeParse(context.motionId).success || context.quorumBasis !== "headcount"
    || !decisionRatio.safeParse(context.threshold).success || context.threshold === "0.0000"
    || !decisionRatio.safeParse(context.quorumThreshold).success || !Array.isArray(context.units)
    || context.units.length === 0 || context.units.length > 100_000) throw new InvalidDecisionEvidenceError();
  const seen = new Set<string>();
  for (const unit of context.units) {
    if (!canonicalDecisionId.safeParse(unit.unitId).success || seen.has(unit.unitId)
      || scaledDecisionDecimal(unit.weight) === 0n) throw new InvalidDecisionEvidenceError();
    seen.add(unit.unitId);
  }
  const leaves = context.units.map((unit) => sha256(Buffer.concat([
    Buffer.from([2]), Buffer.from(context.motionId + unit.unitId + unit.weight),
  ])));
  leaves.push(sha256(Buffer.concat([
    Buffer.from([3]), Buffer.from(context.motionId + context.threshold + context.quorumBasis + context.quorumThreshold),
  ])));
  let level: Uint8Array[] = leaves.sort((a, b) => Buffer.compare(a, b));
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 === level.length ? level[i]! : sha256(Buffer.concat([Buffer.from([1]), level[i]!, level[i + 1]!])));
    }
    level = next;
  }
  return hex(level[0]!);
}
