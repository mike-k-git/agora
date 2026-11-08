import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { ApplicationError } from "../../errors/application-error";
import { withActiveUserLifecycle, type UserLifecycleTimeouts } from "../auth/user-lifecycle";
import {
  decodeNoticeCursor, encodeNoticeCursor, noticeReadIdsSchema, NOTICE_PAGE_SIZE,
  type PublicationNotice, type NoticePosition,
} from "./schema";

/** Candidate only. Identity stays on the retained recipient row, not admin scope
 * or a unit's present owner. The service borrows the app's pool and never closes it.
 */
export function createPublicationNotices(prisma: PrismaClient, lifecycleTimeouts?: UserLifecycleTimeouts) {
  return {
    async list(userId: string, cursor?: string): Promise<{ items: PublicationNotice[]; nextCursor: string | null }> {
      const after: NoticePosition | undefined = cursor === undefined ? undefined : decodeNoticeCursor(cursor, userId);
      return withActiveUserLifecycle(prisma, userId, async (tx) => {
        const rows = await tx.$queryRaw<PublicationNotice[]>(Prisma.sql`
          SELECT n.id, n.type, n.publication_motion_id AS "motionId", motion.title AS "motionTitle",
                 m.id AS "membershipId", m.organization_id AS "organizationId", m.unit_id AS "unitId",
                 to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
                 to_char(n.read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "readAt"
          FROM notifications n JOIN memberships m ON m.id = n.recipient_membership_id
          JOIN motions motion ON motion.id = n.publication_motion_id
          WHERE m.user_id = ${userId}::uuid AND n.publication_transition_id IS NOT NULL
            AND n.type = 'MOTION_PUBLISHED'
            ${after ? Prisma.sql`AND (n.created_at, n.id) < (${after.at}::timestamptz, ${after.id}::uuid)` : Prisma.empty}
          ORDER BY n.created_at DESC, n.id DESC LIMIT ${NOTICE_PAGE_SIZE + 1}
        `);
        const items = rows.slice(0, NOTICE_PAGE_SIZE), last = items.at(-1);
        return { items, nextCursor: rows.length > NOTICE_PAGE_SIZE && last
          ? encodeNoticeCursor(userId, { at: last.createdAt, id: last.id }) : null };
      }, lifecycleTimeouts);
    },
    async markRead(userId: string, notificationIds: readonly string[]): Promise<void> {
      const parsed = noticeReadIdsSchema.safeParse(notificationIds);
      if (!parsed.success) throw new ApplicationError({ detail: "The request contains invalid input.", statusCode: 400 });
      const ids = [...new Set(parsed.data)].sort();
      const targets = Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`));
      await withActiveUserLifecycle(prisma, userId, async (tx) => {
        // Lock a bounded explicit set in UUID order, so overlapping batches do
        // not acquire the same rows in opposite orders. Validate ALL before writes.
        const owned = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT n.id FROM notifications n JOIN memberships m ON m.id = n.recipient_membership_id
          WHERE n.id IN (${targets}) AND m.user_id = ${userId}::uuid
            AND n.publication_transition_id IS NOT NULL AND n.type = 'MOTION_PUBLISHED'
          ORDER BY n.id FOR UPDATE OF n
        `);
        if (owned.length !== ids.length) throw new ApplicationError({ detail: "The notification was not found.", statusCode: 404 });
        // Recipient identity is immutable and erasure cannot pass the held actor
        // lifecycle lock. Newly published rows outside the explicit set stay unread.
        const updated = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          UPDATE notifications n SET read_at = COALESCE(n.read_at, clock_timestamp())
          WHERE n.id IN (${targets}) RETURNING n.id
        `);
        if (updated.length !== ids.length) throw new ApplicationError({ detail: "The notification was not found.", statusCode: 404 });
      }, lifecycleTimeouts);
    },
  };
}
export type PublicationNotices = ReturnType<typeof createPublicationNotices>;
