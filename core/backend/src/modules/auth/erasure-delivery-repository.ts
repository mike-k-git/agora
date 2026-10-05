import type { PrismaClient } from "../../generated/prisma/client";
import { createFencedOutbox, type DeliveryLease } from "../delivery/outbox";

export interface AccountErasureDeliveryEvent extends DeliveryLease {
  eventId: string;
  type: string;
  schemaVersion: number;
  subjectId: string;
  erasedAt: Date;
}

export interface AccountErasureDeliveryRepository {
  claimPending(limit: number, leaseSeconds: number): Promise<AccountErasureDeliveryEvent[]>;
  beginDispatch(claim: AccountErasureDeliveryEvent, minimumRemainingSeconds?: number): Promise<boolean>;
  heartbeat(claim: AccountErasureDeliveryEvent, leaseSeconds: number): Promise<boolean>;
  markDelivered(claim: AccountErasureDeliveryEvent): Promise<boolean>;
  markDuplicate(claim: AccountErasureDeliveryEvent): Promise<boolean>;
  markBlocked(claim: AccountErasureDeliveryEvent, errorCode: string): Promise<boolean>;
  requeueTerminal(eventId: string): Promise<boolean>;
  reschedule(claim: AccountErasureDeliveryEvent, retrySeconds: number, errorCode: string): Promise<boolean>;
  getStatusCounts(): Promise<{ pending: number; delivered: number; duplicate: number; blocked: number }>;
}

export function createAccountErasureDeliveryRepository(prisma: PrismaClient): AccountErasureDeliveryRepository {
  const outbox = createFencedOutbox(prisma, "erasure");
  return {
    async claimPending(limit, leaseSeconds) {
      const claims = await outbox.claimPending(limit, leaseSeconds);
      const events = await prisma.accountErasureEvent.findMany({
        where: { id: { in: claims.map((claim) => claim.jobId) } },
      });
      const byId = new Map(events.map((event) => [event.id, event]));
      return claims.map((claim) => {
        const event = byId.get(claim.jobId)!;
        return {
          eventId: event.id, type: event.type, schemaVersion: event.schemaVersion,
          subjectId: event.subjectId, erasedAt: event.erasedAt,
          attemptCount: claim.attemptCount, leaseToken: claim.leaseToken,
          leaseExpiresAt: claim.leaseExpiresAt,
        };
      });
    },
    beginDispatch: (claim, minimumRemainingSeconds = 0) => outbox.beginDispatch(claim.eventId, claim.leaseToken, minimumRemainingSeconds),
    heartbeat: (claim, leaseSeconds) => outbox.heartbeat(claim.eventId, claim.leaseToken, leaseSeconds),
    markDelivered: (claim) => outbox.finish(claim.eventId, claim.leaseToken, { kind: "delivered" }),
    markDuplicate: (claim) => outbox.finish(claim.eventId, claim.leaseToken, { kind: "duplicate" }),
    markBlocked: (claim, errorCode) => outbox.finish(claim.eventId, claim.leaseToken, { kind: "blocked", errorCode }),
    requeueTerminal: (eventId) => outbox.requeueTerminal(eventId),
    reschedule: (claim, retrySeconds, errorCode) => outbox.finish(claim.eventId, claim.leaseToken, { kind: "retry", errorCode }, retrySeconds),
    async getStatusCounts() {
      const rows = await prisma.accountErasureDelivery.groupBy({ by: ["status"], _count: true });
      const counts = { pending: 0, delivered: 0, duplicate: 0, blocked: 0 };
      for (const row of rows) counts[row.status.toLowerCase() as keyof typeof counts] = row._count;
      return counts;
    },
  };
}
