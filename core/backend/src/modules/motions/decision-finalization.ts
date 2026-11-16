import { createHash } from "node:crypto";
import { z } from "zod";

import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import {
  configureUserLifecycleTransaction, DEFAULT_USER_LIFECYCLE_TIMEOUTS, throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS, validateUserLifecycleTimeouts, type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { createDecisionVerifier, type FrozenDecisionContext, type VerifiedDecisionEvidence, type DecisionVerificationResult } from "./decision-verifier";
import { withMotionStatusActor } from "./status-actor";

export interface DecisionCaptureHandle { readonly kind: "decision-capture" }
export interface DecisionWriteHandle { readonly kind: "decision-write" }
type Refusal = { kind: "operator"; errorCode: "invalid_decision_target" | "invalid_decision_capture" | "invalid_decision_write"
  | "decision_capture_refused" | "decision_fence_changed" | "decision_result_conflict" | "decision_terminal_mismatch" };
type CaptureResult = { kind: "captured"; handle: DecisionCaptureHandle } | { kind: "already-finalized" } | Refusal;
type VerifyResult = Exclude<DecisionVerificationResult, { kind: "verified" }> | Refusal | { kind: "verified"; handle: DecisionWriteHandle };
type CommitResult = { kind: "stored" | "replay" } | Refusal;
interface Capture { context: FrozenDecisionContext; sealCommandId: string; contextFence: string; lifecycleFence: string }
interface Write { capture: Capture; evidence: VerifiedDecisionEvidence }

const terminal = { passed: "CLOSED_YES", failed: "CLOSED_NO", no_quorum: "CANCELLED_NO_QUORUM" } as const;
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
const refuse = (errorCode: Refusal["errorCode"]): Refusal => ({ kind: "operator", errorCode });

/** Inactive internal composition. This factory constructs its own verifier:
 * callers cannot inject an inspect()/verified:true adapter to authorize writes.
 * No route, tally transport, discovery, timer, runtime config or activation.
 */
export function createDecisionFinalization(prisma: PrismaClient, options: {
  verification: Parameters<typeof createDecisionVerifier>[0];
  lifecycleTimeouts?: UserLifecycleTimeouts;
}) {
  const verifier = createDecisionVerifier(options.verification);
  const maxUnits = options.verification.maxFrozenUnits;
  const timeouts = { ...(options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS) };
  validateUserLifecycleTimeouts(timeouts);
  const captures = new WeakMap<object, Capture>(), writes = new WeakMap<object, Write>();
  function get<T>(map: WeakMap<object, T>, handle: unknown): T | undefined {
    return typeof handle === "object" && handle !== null ? map.get(handle) : undefined;
  }
  async function transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await prisma.$transaction(async (tx) => {
        await configureUserLifecycleTransaction(tx, timeouts);
        return run(tx);
      }, USER_LIFECYCLE_TRANSACTION_OPTIONS);
    } catch (error) { throwUserLifecycleTimeout(error); }
  }
  async function lock(tx: Prisma.TransactionClient, motionId: string) {
    if ((await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM motions WHERE id=${motionId}::uuid FOR UPDATE`).length !== 1) return false;
    await tx.$queryRaw`SELECT id FROM motion_commands WHERE motion_id=${motionId}::uuid ORDER BY id FOR UPDATE`;
    // The motion lock already serializes supported writers. Retain the aggregate
    // lock to make the evidence read/replay lock explicit; it is not an
    // independent serialization requirement or a substitute for motion-first order.
    await tx.$queryRaw`SELECT motion_id FROM motion_decision_aggregates WHERE motion_id=${motionId}::uuid FOR UPDATE`;
    return true;
  }
  async function state(tx: Prisma.TransactionClient, motionId: string) {
    // This READ COMMITTED statement runs AFTER all waits. Native timestamp and
    // journal/command generations are fingerprinted, never JS-rounded dates.
    const [row] = await tx.$queryRaw<Array<{
      status: string | null; ready: boolean | null; context: string; lifecycle: string;
      sealCommandId: string | null; sealTxHash: string | null;
      threshold: string | null; quorumThreshold: string | null; quorumBasis: string | null;
    }>>`
      WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS now)
      SELECT m.status::text AS status,s.id AS "sealCommandId",s.provider_tx_hash AS "sealTxHash",
        r.passing_threshold::text AS threshold,r.quorum_threshold::text AS "quorumThreshold",r.quorum_basis::text AS "quorumBasis",
        jsonb_build_object('opens',m.opens_at,'closes',m.closes_at,'snapshot',to_jsonb(r),
          'commands',(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM motion_commands c WHERE c.motion_id=m.id))::text AS context,
        jsonb_build_object('status',m.status,'updated',m.updated_at,
          'journal',(SELECT max(j.id)::text FROM motion_status_transitions j WHERE j.motion_id=m.id))::text AS lifecycle,
        (m.opens_at<m.closes_at AND m.closes_at<=observed.now
          AND m.cancel_reason IS NULL AND m.cancelled_at IS NULL AND m.cancelled_by_user_id IS NULL
          AND NOT EXISTS(SELECT 1 FROM motion_cancellation_requests WHERE motion_id=m.id)
          AND NOT EXISTS(SELECT 1 FROM motion_commands WHERE motion_id=m.id AND type='cancel')
          AND s.status='delivered' AND s.provider_tx_hash ~ '^[0-9a-f]{64}$'
          AND s.completed_at<=observed.now AND s.lease_token IS NULL AND s.lease_expires_at IS NULL
          AND o.status='delivered' AND o.provider_tx_hash ~ '^[0-9a-f]{64}$'
          AND o.lease_token IS NULL AND o.lease_expires_at IS NULL
          AND o.first_confirmation_timely IS TRUE AND o.first_confirmed_at>=r.frozen_at
          AND o.first_confirmed_at<=observed.now AND open_confirmation_is_timely(o.first_confirmed_at,m.closes_at)) AS ready
      FROM motions m LEFT JOIN motion_roster_snapshots r ON r.motion_id=m.id
      LEFT JOIN motion_commands o ON o.motion_id=m.id AND o.type='open'
      LEFT JOIN motion_commands s ON s.motion_id=m.id AND s.type='seal'
      CROSS JOIN observed WHERE m.id=${motionId}::uuid
    `;
    const units = await tx.$queryRaw<Array<{ unitId: string; weight: string }>>`
      SELECT unit_id AS "unitId",weight::text AS weight FROM motion_roster_units
      WHERE motion_id=${motionId}::uuid ORDER BY unit_id LIMIT ${maxUnits + 1}
    `;
    return { row, units, contextFence: fingerprint({ context: row?.context, units }), lifecycleFence: fingerprint(row?.lifecycle) };
  }
  function wire(write: Write) {
    const { tally: t, chain } = write.evidence;
    return {
      motionId: t.motion_id, sealCommandId: write.capture.sealCommandId, outcome: t.outcome,
      tallyYes: t.tally_yes, tallyNo: t.tally_no, quorumMet: t.quorum_met,
      sealedRoot: t.sealed_root, anchoredTx: t.anchored_tx, sealedAt: t.sealed_at,
      decisionDigest: t.signed_decision.primitive, signature: t.signed_decision.signature, preimageVersion: t.signed_decision.preimage_version,
      rosterRoot: t.roster_root, passingThreshold: t.threshold, quorumBasis: "HEADCOUNT" as const,
      quorumThreshold: t.quorum_threshold, leafCount: BigInt(t.leaf_count),
      chainId: chain.chainId, contractAddress: chain.contractAddress, writerAddress: chain.writerAddress, blockTag: chain.blockTag,
    };
  }

  return {
    async capture(input: unknown): Promise<CaptureResult> {
      const parsed = z.uuid().transform((id) => id.toLowerCase()).safeParse(input);
      if (!parsed.success) return refuse("invalid_decision_target");
      const motionId = parsed.data;
      return transaction(async (tx) => {
        if (!await lock(tx, motionId)) return refuse("decision_capture_refused");
        const existing = await tx.motionDecisionAggregate.findUnique({ where: { motionId } });
        const current = await state(tx, motionId), r = current.row;
        // A stored aggregate is never re-verified against a later/reset chain.
        // This is not a public result response and returns none of its contents.
        if (existing) return r?.status === terminal[existing.outcome as keyof typeof terminal]
          ? { kind: "already-finalized" } : refuse("decision_terminal_mismatch");
        if (!r || r.status !== "SEAL_IN_PROGRESS" || r.ready !== true || !r.sealCommandId || !r.sealTxHash
          || !r.threshold || !r.quorumThreshold || r.quorumBasis !== "headcount"
          || current.units.length < 1 || current.units.length > maxUnits) return refuse("decision_capture_refused");
        const handle: DecisionCaptureHandle = Object.freeze({ kind: "decision-capture" });
        captures.set(handle, { context: { motionId, sealTxHash: r.sealTxHash, threshold: r.threshold,
          quorumBasis: "headcount", quorumThreshold: r.quorumThreshold, units: current.units },
          sealCommandId: r.sealCommandId, contextFence: current.contextFence, lifecycleFence: current.lifecycleFence });
        return { kind: "captured", handle };
      });
    },
    inspectCapture(handle: unknown): FrozenDecisionContext {
      const capture = get(captures, handle);
      if (!capture) throw new Error("Invalid decision capture");
      return structuredClone(capture.context);
    },
    async verify(handle: unknown, tally: unknown): Promise<VerifyResult> {
      const capture = get(captures, handle);
      if (!capture) return refuse("invalid_decision_capture");
      // No database transaction spans verification/RPC. Verifier parses/clones
      // untrusted input before any await and owns its per-instance capability.
      const result = await verifier.verify(capture.context, tally);
      if (result.kind !== "verified") return result;
      const writeHandle: DecisionWriteHandle = Object.freeze({ kind: "decision-write" });
      writes.set(writeHandle, { capture, evidence: verifier.inspect(result.handle) });
      return { kind: "verified", handle: writeHandle };
    },
    async commit(handle: unknown): Promise<CommitResult> {
      const write = get(writes, handle);
      if (!write) return refuse("invalid_decision_write");
      const motionId = write.capture.context.motionId, data = wire(write), status = terminal[write.evidence.tally.outcome];
      return transaction(async (tx) => {
        if (!await lock(tx, motionId)) return refuse("decision_fence_changed");
        const current = await state(tx, motionId);
        const existing = await tx.motionDecisionAggregate.findUnique({ where: { motionId } });
        if (existing) {
          // Compare ALL retained wire fields (unsigned fields included) and trust
          // authority. A later verification block/time is not another result and
          // must not rewrite the first verification observation.
          if (!(Object.keys(data) as Array<keyof typeof data>).every((key) => existing[key] === data[key])) return refuse("decision_result_conflict");
          if (current.row?.status !== status) return refuse("decision_terminal_mismatch");
          if (current.row.ready !== true || current.contextFence !== write.capture.contextFence) return refuse("decision_fence_changed");
          return { kind: "replay" };
        }
        if (current.row?.ready !== true || current.row.status !== "SEAL_IN_PROGRESS"
          || current.contextFence !== write.capture.contextFence || current.lifecycleFence !== write.capture.lifecycleFence) return refuse("decision_fence_changed");
        await tx.motionDecisionAggregate.create({ data: { ...data, blockNumber: write.evidence.chain.blockNumber,
          blockHash: write.evidence.chain.blockHash, blockTimestamp: write.evidence.chain.blockTimestamp,
          verifiedAt: new Date(write.evidence.chain.verifiedAt) } });
        await withMotionStatusActor(tx, null, () => tx.motion.update({ where: { id: motionId }, data: { status } }));
        return { kind: "stored" };
      });
    },
  };
}
