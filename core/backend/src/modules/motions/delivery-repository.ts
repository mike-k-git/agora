import type { PrismaClient } from "../../generated/prisma/client";
import { createFencedOutbox, type DeliveryLease } from "../delivery/outbox";
import type { OutboxOutcome } from "../delivery/outbox";
import type { FrozenMotionOpenSnapshot } from "./open-payload";
import type { MotionOpenResult } from "./vms-open-client";
import { withMotionStatusActor } from "./status-actor";

export interface MotionDeliveryClaim extends DeliveryLease {
  commandId: string;
  motionId: string;
  type: "OPEN";
}

export interface OpenCompletion {
  applied: boolean;
  kind: "delivered" | "retry" | "blocked" | "cancelled";
  errorCode?: string;
}

export interface MotionOpenDeliveryRepository {
  claimPending(limit: number, leaseSeconds: number): Promise<MotionDeliveryClaim[]>;
  getSnapshot(claim: MotionDeliveryClaim): Promise<FrozenMotionOpenSnapshot | null>;
  beginDispatch(claim: MotionDeliveryClaim, minimumRemainingSeconds?: number): Promise<boolean>;
  applyResult(claim: MotionDeliveryClaim, result: MotionOpenResult, retrySeconds: number): Promise<OpenCompletion>;
}

// Only OPEN is claimable in this persistence slice. Future SEAL/CANCEL workers
// must add their accepted eligibility/ordering rules before claiming those jobs.
export function createMotionDeliveryRepository(prisma: PrismaClient) {
  const outbox = createFencedOutbox(prisma, "motion");
  return {
    async claimPending(limit: number, leaseSeconds: number): Promise<MotionDeliveryClaim[]> {
      const claims = await outbox.claimPending(limit, leaseSeconds);
      const commands = await prisma.motionCommand.findMany({
        where: { id: { in: claims.map((claim) => claim.jobId) } },
        select: { id: true, motionId: true },
      });
      const byId = new Map(commands.map((command) => [command.id, command]));
      return claims.map((claim) => ({
        commandId: claim.jobId, motionId: byId.get(claim.jobId)!.motionId, type: "OPEN",
        attemptCount: claim.attemptCount, leaseToken: claim.leaseToken,
        leaseExpiresAt: claim.leaseExpiresAt,
      }));
    },
    async getSnapshot(claim: MotionDeliveryClaim): Promise<FrozenMotionOpenSnapshot | null> {
      const command = await prisma.motionCommand.findUnique({
        where: { id: claim.commandId },
        include: { motion: { include: { rosterSnapshot: {
          include: { units: { include: { authorizations: true } } },
        } } } },
      });
      if (command?.type !== "OPEN" || command.motionId !== claim.motionId) return null;
      return command.motion.rosterSnapshot;
    },
    beginDispatch: (claim: MotionDeliveryClaim, minimumRemainingSeconds = 0) => outbox.beginDispatch(claim.commandId, claim.leaseToken, minimumRemainingSeconds),
    heartbeat: (claim: MotionDeliveryClaim, leaseSeconds: number) => outbox.heartbeat(claim.commandId, claim.leaseToken, leaseSeconds),
    markDelivered: (claim: MotionDeliveryClaim) => outbox.finish(claim.commandId, claim.leaseToken, { kind: "delivered" }),
    markBlocked: (claim: MotionDeliveryClaim, errorCode: string) => outbox.finish(claim.commandId, claim.leaseToken, { kind: "blocked", errorCode }),
    reschedule: (claim: MotionDeliveryClaim, retrySeconds: number, errorCode: string) => outbox.finish(claim.commandId, claim.leaseToken, { kind: "retry", errorCode }, retrySeconds),
    requeueTerminal: (commandId: string) => outbox.requeueTerminal(commandId),
    async applyResult(claim: MotionDeliveryClaim, result: MotionOpenResult, retrySeconds: number): Promise<OpenCompletion> {
      return outbox.withTransaction(async (tx) => {
        // Domain row before command row, consistent with publication/freeze and
        // cancellation enqueue. No transaction or lifecycle lock spans HTTP.
        const motions = await tx.$queryRaw<Array<{ status: string | null }>>`
          SELECT status::text AS status FROM motions WHERE id = ${claim.motionId}::uuid FOR UPDATE
        `;
        const motion = motions[0];
        const commands = await tx.$queryRaw<Array<{ motionId: string; type: string; txHash: string | null }>>`
          SELECT motion_id AS "motionId", type::text AS type, provider_tx_hash AS "txHash"
          FROM motion_commands WHERE id = ${claim.commandId}::uuid FOR UPDATE
        `;
        const command = commands[0];
        if (motion === undefined || command?.type !== "open" || command.motionId !== claim.motionId) {
          return { applied: false, kind: "blocked", errorCode: "invalid_open_claim" };
        }

        let kind: OpenCompletion["kind"];
        let outcome: OutboxOutcome;
        let errorCode: string | undefined;
        if (result.kind === "success") {
          if (!/^[0-9a-f]{64}$/u.test(result.txHash) || result.txHash.length !== 64) {
            kind = "blocked"; errorCode = "invalid_open_response";
          } else if (command.txHash !== null && command.txHash !== result.txHash) {
            kind = "blocked"; errorCode = "open_receipt_conflict";
          } else if (motion.status === null || ["DRAFT", "IN_PROGRESS"].includes(motion.status)) {
            kind = "blocked"; errorCode = "invalid_open_motion_state";
          } else {
            kind = "delivered";
          }
        } else if (result.kind === "retry" || result.kind === "retry-or-cancel") {
          // This worker never dispatches CANCEL. Insufficient funds cannot
          // manufacture resolution of an older ambiguous anchoring attempt.
          kind = "retry"; errorCode = result.errorCode;
        } else if (result.kind === "cancelled" && ["PUBLISHED", "OPEN", "CANCELLED_BY_ADMIN"].includes(motion.status ?? "")) {
          kind = "cancelled"; errorCode = result.errorCode;
        } else {
          kind = "blocked";
          errorCode = result.kind === "cancelled" ? "open_lifecycle_conflict" : result.errorCode;
        }
        outcome = kind === "delivered" ? { kind: "delivered" }
          : kind === "retry" ? { kind: "retry", errorCode: errorCode! }
          : { kind: "blocked", errorCode: errorCode! };

        const applied = await outbox.finishInTransaction(
          tx, claim.commandId, claim.leaseToken, outcome, retrySeconds,
          () => withMotionStatusActor(tx, null, async () => {
            if (kind === "delivered" && result.kind === "success") {
              await tx.motionCommand.update({ where: { id: claim.commandId }, data: { providerTxHash: result.txHash } });
              // A durable CANCEL command is the intent marker, even before its
              // delivery. The motion lock serializes enqueue with this check.
              await tx.$executeRaw`
                UPDATE motions SET status = 'OPEN', updated_at = clock_timestamp()
                WHERE id = ${claim.motionId}::uuid AND status = 'PUBLISHED'
                  AND NOT EXISTS (SELECT 1 FROM motion_commands
                    WHERE motion_id = ${claim.motionId}::uuid AND type = 'cancel')
              `;
            } else if (kind === "cancelled") {
              // Preserve the Core-owned reason, actor and cancellation time;
              // the OPEN error carries none of those fields.
              await tx.$executeRaw`
                UPDATE motions SET status = 'CANCELLED_BY_ADMIN', updated_at = clock_timestamp()
                WHERE id = ${claim.motionId}::uuid AND status IN ('PUBLISHED', 'OPEN')
              `;
            }
          }),
        );
        return { applied, kind, ...(errorCode === undefined ? {} : { errorCode }) };
      });
    },
  };
}
