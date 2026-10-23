import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { createFencedOutbox } from "../delivery/outbox";
import { InvalidRecoveryInputError, RecoveryRefusedError, parseRecoveryActor, type RecoveryActor } from "../delivery/recovery";
import { withMotionStatusActor } from "./status-actor";

const motionId = z.uuid().transform((id) => id.toLowerCase());
const requestSchema = z.strictObject({
  motionId, requestId: motionId, expectedFence: z.string().length(64).regex(/^[0-9a-f]{64}$/u),
  reasonCode: z.literal("voting_never_opened"),
});
export type MotionCancellationInput = z.infer<typeof requestSchema>;
export function parseMotionCancellation(input: unknown): MotionCancellationInput {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new InvalidRecoveryInputError();
  return parsed.data;
}
export function parseMotionInspection(input: unknown): string {
  const parsed = motionId.safeParse(input);
  if (!parsed.success) throw new InvalidRecoveryInputError();
  return parsed.data;
}

export interface MotionCancellationInspection {
  motionId: string; status: string | null; expired: boolean; fence: string;
  route: "local" | "remote"; confirmation: "timely" | "late" | null;
}
export interface MotionCancellationResult {
  motionId: string; requestId: string; route: string; alreadyApplied: boolean;
}
export interface MotionCancellationRepository {
  inspect(id: string): Promise<MotionCancellationInspection>;
  cancel(request: MotionCancellationInput, actor: RecoveryActor): Promise<MotionCancellationResult>;
}

export function createMotionCancellationRepository(prisma: PrismaClient): MotionCancellationRepository {
  const transactions = createFencedOutbox(prisma, "motion");
  async function load(tx: Prisma.TransactionClient, id: string) {
    // All writers either hold the motion lock (preparation/completion/enqueue)
    // or the command lock (claim/dispatch/observation/recovery). Never invert it.
    const motions = await tx.$queryRaw<Array<{ status: string | null; evidence: string; snapshot: boolean; adminIntent: boolean }>>`
      SELECT status::text AS status,
        jsonb_build_array(id, status, opens_at, closes_at, updated_at,
          cancel_reason, cancelled_at, cancelled_by_user_id)::text AS evidence,
        EXISTS (SELECT 1 FROM motion_roster_snapshots WHERE motion_id = motions.id) AS snapshot,
        (cancel_reason IS NOT NULL OR cancelled_at IS NOT NULL OR cancelled_by_user_id IS NOT NULL) AS "adminIntent"
      FROM motions WHERE id = ${id}::uuid FOR UPDATE
    `;
    if (!motions[0]) throw new RecoveryRefusedError("not_found");
    const commands = await tx.$queryRaw<Array<{ id: string; type: string; attemptCount: number; txHash: string | null; timely: boolean | null; evidence: string }>>`
      SELECT id, type::text AS type, attempt_count AS "attemptCount", provider_tx_hash AS "txHash",
        first_confirmation_timely AS timely, to_jsonb(motion_commands)::text AS evidence
      FROM motion_commands WHERE motion_id = ${id}::uuid ORDER BY id FOR UPDATE
    `;
    const attempts = await tx.$queryRaw<Array<{ legacy: boolean; dispatched: boolean; evidence: string }>>`
      SELECT legacy, dispatch_started_at IS NOT NULL AS dispatched, to_jsonb(a)::text AS evidence
      FROM delivery_attempts a WHERE motion_command_id IN (SELECT id FROM motion_commands WHERE motion_id = ${id}::uuid)
      ORDER BY id FOR UPDATE
    `;
    const intent = await tx.motionCancellationRequest.findUnique({ where: { motionId: id } });
    // Sample eligibility after every required lock wait, not in the locking SELECT.
    const times = await tx.$queryRaw<Array<{ expired: boolean }>>`
      SELECT COALESCE(closes_at <= clock_timestamp(), false) AS expired FROM motions WHERE id = ${id}::uuid
    `;
    const expired = times[0]!.expired;
    const open = commands.find((c) => c.type === "open");
    const route = open === undefined || (open.txHash === null && open.attemptCount === attempts.length
      && attempts.every((a) => !a.legacy && !a.dispatched)) ? "local" : "remote";
    const fence = createHash("sha256").update(JSON.stringify([
      motions[0].evidence, motions[0].snapshot, commands.map((c) => c.evidence), attempts.map((a) => a.evidence), intent?.id ?? null,
    ])).digest("hex");
    return { motion: motions[0], commands, open, intent, inspection: {
      motionId: id, status: motions[0].status, expired, fence, route,
      confirmation: open?.timely === true ? "timely" : open?.timely === false ? "late" : null,
    } satisfies MotionCancellationInspection };
  }
  return {
    inspect: (id) => transactions.withTransaction(async (tx) => (await load(tx, parseMotionInspection(id))).inspection),
    cancel: (input, context) => transactions.withTransaction(async (tx) => {
      const request = parseMotionCancellation(input);
      const actor = parseRecoveryActor(context);
      // Shared namespace with #167: conflicting IDs across either action family
      // refuse under this same advisory lock, before any domain/job lock.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`core.delivery-recovery:${request.requestId}`}::text, 0::bigint))`;
      if (await tx.deliveryRecoveryRequest.findUnique({ where: { id: request.requestId } })) throw new RecoveryRefusedError("request_conflict");
      const previous = await tx.motionCancellationRequest.findUnique({ where: { id: request.requestId } });
      if (previous) {
        if (previous.motionId !== request.motionId || previous.expectedFence !== request.expectedFence
          || previous.reasonCode !== request.reasonCode || previous.actorUid !== actor.uid || previous.actorGid !== actor.gid) {
          throw new RecoveryRefusedError("request_conflict");
        }
        return { motionId: request.motionId, requestId: request.requestId, route: previous.route, alreadyApplied: true };
      }
      const state = await load(tx, request.motionId);
      if (state.inspection.fence !== request.expectedFence || !state.inspection.expired
        || state.motion.status !== "PUBLISHED" || state.motion.adminIntent || state.intent
        || state.commands.some((c) => c.type !== "open") || state.open?.timely === true
        || (state.open?.txHash != null && state.open.timely === null)
        || (!state.open && state.motion.snapshot)) throw new RecoveryRefusedError("state_changed");
      const route = state.inspection.route;
      await tx.motionCancellationRequest.create({ data: {
        id: request.requestId, motionId: request.motionId, expectedFence: request.expectedFence,
        reasonCode: request.reasonCode, actorUid: actor.uid, actorGid: actor.gid, route,
      } });
      if (route === "local") {
        // Honest local abort, not fabricated provider delivery. Keep snapshots,
        // commands and claimed attempts; immutable intent fences every later send.
        await withMotionStatusActor(tx, null, () => tx.$executeRaw`
          UPDATE motions SET status = 'CANCELLED_BY_ADMIN' WHERE id = ${request.motionId}::uuid
        `);
      } else {
        await tx.$executeRaw`
          INSERT INTO motion_commands(id, motion_id, type, created_at)
          VALUES (gen_random_uuid(), ${request.motionId}::uuid, 'cancel', clock_timestamp())
        `;
      }
      return { motionId: request.motionId, requestId: request.requestId, route, alreadyApplied: false };
    }),
  };
}
