import type { PrismaClient } from "../../generated/prisma/client";

export interface AccountErasureDeliveryEvent {
  eventId: string;
  type: string;
  schemaVersion: number;
  subjectId: string;
  erasedAt: Date;
  attemptCount: number;
}

export interface AccountErasureDeliveryRepository {
  claimPending(
    limit: number,
    now: Date,
    leaseUntil: Date,
  ): Promise<AccountErasureDeliveryEvent[]>;
  markDelivered(eventId: string): Promise<void>;
  markDuplicate(eventId: string): Promise<void>;
  markBlocked(eventId: string, errorCode: string): Promise<void>;
  requeueTerminal(eventId: string, now: Date): Promise<boolean>;
  reschedule(
    eventId: string,
    nextAttemptAt: Date,
    errorCode: string,
  ): Promise<void>;
  getStatusCounts(): Promise<{
    pending: number;
    delivered: number;
    duplicate: number;
    blocked: number;
  }>;
}

export function createAccountErasureDeliveryRepository(
  prisma: PrismaClient,
): AccountErasureDeliveryRepository {
  return {
    claimPending(limit, now, leaseUntil) {
      return prisma.$transaction(async (transaction) => {
        const events = await transaction.$queryRaw<AccountErasureDeliveryEvent[]>`
          SELECT
            deliveries.event_id AS "eventId",
            events.type AS "type",
            events.schema_version AS "schemaVersion",
            events.subject_id AS "subjectId",
            events.erased_at AS "erasedAt",
            deliveries.attempt_count AS "attemptCount"
          FROM account_erasure_deliveries AS deliveries
          INNER JOIN account_erasure_events AS events
            ON events.id = deliveries.event_id
          WHERE deliveries.status = 'pending'
            AND deliveries.next_attempt_at <= ${now}
          ORDER BY deliveries.next_attempt_at, deliveries.event_id
          FOR UPDATE OF deliveries SKIP LOCKED
          LIMIT ${limit}
        `;

        for (const event of events) {
          await transaction.accountErasureDelivery.update({
            where: { eventId: event.eventId },
            data: {
              nextAttemptAt: leaseUntil,
              attemptCount: { increment: 1 },
            },
          });
        }

        return events;
      });
    },
    async markDelivered(eventId) {
      await prisma.accountErasureDelivery.update({
        where: { eventId },
        data: { status: "DELIVERED", lastErrorCode: null },
      });
    },
    async markDuplicate(eventId) {
      await prisma.accountErasureDelivery.update({
        where: { eventId },
        data: { status: "DUPLICATE", lastErrorCode: null },
      });
    },
    async markBlocked(eventId, errorCode) {
      await prisma.accountErasureDelivery.update({
        where: { eventId },
        data: { status: "BLOCKED", lastErrorCode: errorCode },
      });
    },
    async requeueTerminal(eventId, now) {
      const result = await prisma.accountErasureDelivery.updateMany({
        where: {
          eventId,
          status: { in: ["DELIVERED", "DUPLICATE", "BLOCKED"] },
        },
        data: {
          status: "PENDING",
          nextAttemptAt: now,
          lastErrorCode: null,
        },
      });
      return result.count === 1;
    },
    async reschedule(eventId, nextAttemptAt, errorCode) {
      await prisma.accountErasureDelivery.update({
        where: { eventId },
        data: {
          status: "PENDING",
          nextAttemptAt,
          lastErrorCode: errorCode,
        },
      });
    },
    async getStatusCounts() {
      const rows = await prisma.$queryRaw<
        Array<{ status: "pending" | "delivered" | "duplicate" | "blocked"; count: number }>
      >`
        SELECT status::text AS status, count(*)::integer AS count
        FROM account_erasure_deliveries
        GROUP BY status
      `;
      const counts = { pending: 0, delivered: 0, duplicate: 0, blocked: 0 };
      for (const row of rows) counts[row.status] = row.count;
      return counts;
    },
  };
}
