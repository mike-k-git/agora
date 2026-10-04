import type { PrismaClient } from "../../generated/prisma/client";
import { createFencedOutbox, type DeliveryLease } from "../delivery/outbox";

export interface MotionDeliveryClaim extends DeliveryLease {
  commandId: string;
  motionId: string;
  type: "OPEN";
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
    beginDispatch: (claim: MotionDeliveryClaim) => outbox.beginDispatch(claim.commandId, claim.leaseToken),
    heartbeat: (claim: MotionDeliveryClaim, leaseSeconds: number) => outbox.heartbeat(claim.commandId, claim.leaseToken, leaseSeconds),
    markDelivered: (claim: MotionDeliveryClaim) => outbox.finish(claim.commandId, claim.leaseToken, { kind: "delivered" }),
    markBlocked: (claim: MotionDeliveryClaim, errorCode: string) => outbox.finish(claim.commandId, claim.leaseToken, { kind: "blocked", errorCode }),
    reschedule: (claim: MotionDeliveryClaim, retrySeconds: number, errorCode: string) => outbox.finish(claim.commandId, claim.leaseToken, { kind: "retry", errorCode }, retrySeconds),
    requeueTerminal: (commandId: string) => outbox.requeueTerminal(commandId),
  };
}
