import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { concatBytes, utf8ToBytes, hexToBytes, bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import {
  findDeployment,
  readAnchorTx,
  readChain,
  type AnchorTx,
  type Deployment,
} from "@/lib/receipt/chain";

const HEX32 = z.string().regex(/^[0-9a-f]{64}$/u);
const SIG = z.string().regex(/^[0-9a-f]{130}$/u);
const ADDR = z.string().regex(/^0x[0-9a-fA-F]{40}$/u);
const decimal = z.string().regex(/^[0-9]+\.[0-9]{4}$/u);
const ratio = z.string().regex(/^0*(?:0\.[0-9]{4}|1\.0000)$/u);
const uuid = z.uuid().refine((id) => id === id.toLowerCase());

const receiptSchema = z.strictObject({
  motion_id: uuid,
  unit_id: uuid,
  choice: z.enum(["yes", "no"]),
  weight: decimal,
  leaf_index: z.int().gte(0),
  leaf_count: z.int().gte(1),
  salt: HEX32,
  merkle_path: z.array(HEX32),
  signed_decision: z.strictObject({
    primitive: HEX32,
    signature: SIG,
    preimage_version: z.int(),
  }),
  sealed_root: HEX32,
  roster_root: HEX32,
  threshold: ratio.refine((v) => /[1-9]/u.test(v)),
  quorum_basis: z.enum(["headcount", "weight"]),
  quorum_threshold: ratio,
  tally_yes: decimal,
  tally_no: decimal,
  quorum_met: z.boolean(),
  outcome: z.enum(["passed", "failed", "no_quorum"]),
});

const envelopeSchema = z.strictObject({
  receipt: receiptSchema,
  anchored_tx: HEX32,
  chain_id: z.int().gt(0),
  contract: ADDR,
  writer: ADDR,
});

export type Envelope = z.infer<typeof envelopeSchema>;

export function parseEnvelope(text: string): Envelope | "malformed" | "unsupported_version" {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return "malformed";
  }
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return "malformed";
  }
  const r = parsed.data.receipt;
  if (r.leaf_index >= r.leaf_count) {
    return "malformed";
  }
  if (r.signed_decision.preimage_version !== 1) {
    return "unsupported_version";
  }
  return parsed.data;
}

const BALLOT = new Uint8Array([0x00]);
const NODE = new Uint8Array([0x01]);

export function commitment(unitId: string, saltHex: string): Uint8Array {
  return sha256(concatBytes(utf8ToBytes(unitId), hexToBytes(saltHex)));
}

export function ballotLeaf(
  motionId: string,
  commitmentHash: Uint8Array,
  choice: string,
  weight: string,
): Uint8Array {
  return sha256(
    concatBytes(
      BALLOT,
      utf8ToBytes(motionId),
      commitmentHash,
      utf8ToBytes(choice),
      utf8ToBytes(weight),
    ),
  );
}

function node(left: Uint8Array, right: Uint8Array): Uint8Array {
  return sha256(concatBytes(NODE, left, right));
}

export function foldPath(
  leaf: Uint8Array,
  index: number,
  count: number,
  path: Uint8Array[],
): Uint8Array | null {
  if (count < 1 || !(index >= 0 && index < count)) return null;
  let i = 0;
  while (count > 1) {
    const sibling = index ^ 1;
    if (sibling !== count) {
      if (i >= path.length) return null;
      if (index % 2 === 0) {
        leaf = node(leaf, path[i]);
      } else {
        leaf = node(path[i], leaf);
      }
      i += 1;
    }
    index = Math.floor(index / 2);
    count = Math.floor((count + 1) / 2);
  }
  if (i !== path.length) return null;
  return leaf;
}

const U64 = BigInt(2) ** BigInt(64);
const DECIMAL = /^[0-9]+\.[0-9]{4}$/u;

export function scaled(text: string): bigint | null {
  if (!DECIMAL.test(text)) return null;
  const [whole, fraction] = text.split(".");
  const value = BigInt(whole) * BigInt(10000) + BigInt(fraction);
  if (value >= U64) return null;
  return value;
}

function uintWord(n: bigint): Uint8Array {
  return hexToBytes(n.toString(16).padStart(64, "0"));
}

function textWord(s: string): Uint8Array {
  const w = new Uint8Array(32);
  w.set(utf8ToBytes(s));
  return w;
}

function uuidWord(id: string): Uint8Array {
  return hexToBytes(id.replaceAll("-", "") + "0".repeat(32));
}

export function decisionDigest(r: Envelope["receipt"]): string | null {
  const t = scaled(r.threshold);
  const q = scaled(r.quorum_threshold);
  const y = scaled(r.tally_yes);
  const n = scaled(r.tally_no);
  if (t === null || q === null || y === null || n === null) {
    return null;
  }
  const words = [
    uuidWord(r.motion_id),
    uintWord(BigInt(1)),
    uintWord(BigInt(r.signed_decision.preimage_version)),
    hexToBytes(r.roster_root),
    hexToBytes(r.sealed_root),
    uintWord(t),
    textWord(r.quorum_basis),
    uintWord(q),
    uintWord(y),
    uintWord(n),
    uintWord(BigInt(r.quorum_met ? 1 : 0)),
    textWord(r.outcome),
  ];
  return bytesToHex(sha256(concatBytes(...words)));
}

const EIP191 = utf8ToBytes("\x19Ethereum Signed Message:\n32");

export function recoverSigner(digestHex: string, signatureHex: string): string | null {
  try {
    const raw = hexToBytes(signatureHex);
    const v = raw[64];
    const bit = v === 27 || v === 28 ? v - 27 : v;
    if (bit !== 0 && bit !== 1) return null;
    const hash = keccak_256(concatBytes(EIP191, hexToBytes(digestHex)));
    const key = secp256k1.Signature.fromBytes(raw.subarray(0, 64), "compact")
      .addRecoveryBit(bit)
      .recoverPublicKey(hash)
      .toBytes(false);
    return "0x" + bytesToHex(keccak_256(key.subarray(1))).slice(-40);
  } catch {
    return null;
  }
}

export function checkOffline(env: Envelope): {
  ballot: boolean;
  digest: string | null;
  digestOk: boolean;
  signer: string | null;
} {
  const r = env.receipt;
  const leaf = ballotLeaf(r.motion_id, commitment(r.unit_id, r.salt), r.choice, r.weight);
  const root = foldPath(leaf, r.leaf_index, r.leaf_count, r.merkle_path.map(hexToBytes));
  const ballot = root !== null && bytesToHex(root) === r.sealed_root;
  const digest = decisionDigest(r);
  const digestOk = digest !== null && digest === r.signed_decision.primitive;
  const signer = digest === null ? null : recoverSigner(digest, r.signed_decision.signature);
  return { ballot, digest, digestOk, signer };
}

const COMMITTED = "0xa2cb61cbfcc5d5860643ed1fa8df76323db81616d8bcf935d5f09f0183f93f9d";

function anchorMatches(
  tx: AnchorTx,
  d: Deployment,
  motionId: string,
  digest: string,
  pinned: bigint,
): boolean {
  const logs = tx.logs.filter((l) => l.address.toLowerCase() === d.contract);
  if (tx.status !== "0x1" || tx.to?.toLowerCase() !== d.contract || logs.length !== 1) return false;
  const log = logs[0];
  return (
    log.topics.length === 2 &&
    log.topics[0] === COMMITTED &&
    log.topics[1] === "0x" + bytesToHex(uuidWord(motionId)) &&
    log.data.toLowerCase().slice(2, 130) === bytesToHex(uintWord(BigInt(1))) + digest &&
    BigInt(tx.blockNumber) <= pinned
  );
}

export type Summary = Pick<
  Envelope["receipt"],
  "motion_id" | "unit_id" | "choice" | "weight" | "tally_yes" | "tally_no" | "outcome"
>;

export type Verdict =
  | { kind: "counted"; summary: Summary; txUrl: string | null }
  | { kind: "not_counted"; failed: "file" | "ballot" | "result" | "chain" }
  | { kind: "unknown_deployment" }
  | { kind: "unsupported_version" }
  | { kind: "unreachable" };

export async function checkReceipt(text: string, fetchFn: typeof fetch = fetch): Promise<Verdict> {
  const env = parseEnvelope(text);
  if (env === "malformed") return { kind: "not_counted", failed: "file" };
  if (env === "unsupported_version") return { kind: "unsupported_version" };
  const off = checkOffline(env);
  if (!off.ballot) return { kind: "not_counted", failed: "ballot" };
  if (!off.digestOk || off.digest === null || off.signer === null)
    return { kind: "not_counted", failed: "result" };
  const d = findDeployment(env.chain_id, env.contract);
  if (d === null) return { kind: "unknown_deployment" };
  const r = env.receipt;
  const read = await readChain(d, bytesToHex(uuidWord(r.motion_id)), fetchFn);
  if ("failure" in read) return { kind: "unreachable" };
  if (read.writer !== off.signer) return { kind: "not_counted", failed: "result" };
  if (read.slot !== off.digest) return { kind: "not_counted", failed: "chain" };
  const tx = await readAnchorTx(d, env.anchored_tx, fetchFn);
  const linked = tx !== null && anchorMatches(tx, d, r.motion_id, off.digest, read.blockNumber);
  return {
    kind: "counted",
    summary: {
      motion_id: r.motion_id,
      unit_id: r.unit_id,
      choice: r.choice,
      weight: r.weight,
      tally_yes: r.tally_yes,
      tally_no: r.tally_no,
      outcome: r.outcome,
    },
    txUrl: linked && d.txUrl !== null ? d.txUrl("0x" + env.anchored_tx) : null,
  };
}
