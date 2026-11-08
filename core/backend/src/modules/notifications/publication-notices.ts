import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { ApplicationError } from "../../errors/application-error";
import { withActiveUserLifecycle, type UserLifecycleTimeouts } from "../auth/user-lifecycle";
import {
  decodeNoticeCursor, encodeNoticeCursor, NOTICE_PAGE_SIZE,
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
          SELECT n.id, n.type, n.publication_motion_id AS "motionId",
                 m.id AS "membershipId", m.organization_id AS "organizationId", m.unit_id AS "unitId",
                 to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
                 to_char(n.read_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "readAt"
          FROM notifications n JOIN memberships m ON m.id = n.recipient_membership_id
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
    async markRead(userId: string, notificationId: string): Promise<void> {
      await withActiveUserLifecycle(prisma, userId, async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE notifications n SET read_at = COALESCE(n.read_at, clock_timestamp())
          FROM memberships m
          WHERE n.id = ${notificationId}::uuid AND n.recipient_membership_id = m.id
            AND m.user_id = ${userId}::uuid AND n.publication_transition_id IS NOT NULL
            AND n.type = 'MOTION_PUBLISHED'
          RETURNING n.id
        `;
        if (rows.length === 0) throw new ApplicationError({ detail: "The notification was not found.", statusCode: 404 });
      }, lifecycleTimeouts);
    },
  };
}
export type PublicationNotices = ReturnType<typeof createPublicationNotices>;
