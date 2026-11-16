import "server-only";

import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import {
  NOTIFICATION_READ_BATCH,
  type AppNotification,
  type NotificationPage,
} from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import type { ScopedViewer } from "@/lib/auth/viewer";
import { ApiError, listNotifications, markNotificationsRead } from "@/lib/mock/store";
import { routes } from "@/lib/routes";

/**
 * Core's publication notices (#345, `core/backend/src/modules/notifications/`).
 * Strict, as Core's own schema is: a field that appears or goes away means the
 * contract moved, and this says so instead of drawing a half-understood notice.
 */
const coreNoticeSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal("MOTION_PUBLISHED"),
  motionId: z.string().min(1),
  motionTitle: z.string().min(1),
  membershipId: z.string().min(1),
  organizationId: z.string().min(1),
  unitId: z.string().min(1),
  createdAt: z.string().min(1),
  readAt: z.string().nullable(),
});

const corePageSchema = z.strictObject({
  items: z.array(coreNoticeSchema).max(NOTIFICATION_READ_BATCH),
  nextCursor: z.string().nullable(),
});

type CoreNotice = z.infer<typeof coreNoticeSchema>;

/** Core's cursor is opaque and at most 512 characters; anything else is not one. */
export const notificationCursorSchema = z.string().min(1).max(512);

export const markReadBodySchema = z.strictObject({
  notificationIds: z.array(z.string().min(1).max(64)).min(1).max(NOTIFICATION_READ_BATCH),
});

/**
 * A notice in the app's terms, or null for one outside the buildings in scope.
 *
 * Core lists the account's notices across every building. The bell follows the
 * building switch like every other list, so a page may come back shorter than 50;
 * its cursor still leads on.
 */
export function toAppNotification(
  viewer: ScopedViewer,
  notice: CoreNotice,
): AppNotification | null {
  const building = viewer.memberships.find((m) => m.orgId === notice.organizationId);
  if (!building) return null;
  return {
    id: notice.id,
    type: notice.type,
    // The badge already says "Motion published"; the title says which.
    title: notice.motionTitle,
    body: "",
    href: routes.motion(notice.motionId),
    createdAt: notice.createdAt,
    read: notice.readAt !== null,
    org: { id: building.orgId, name: building.orgName ?? "" },
  };
}

export async function readNotificationPage(
  viewer: ScopedViewer,
  cursor: string | null,
): Promise<NotificationPage> {
  if (mockDataEnabled()) return listNotifications(viewer);

  const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const body = await proxyJson<unknown>(`/notifications${query}`, await upstreamAuth(viewer));
  const page = corePageSchema.safeParse(body);
  if (!page.success) {
    throw new ApiError(502, "The backend's GET /notifications response did not match the expected shape.");
  }
  return {
    items: page.data.items
      .map((notice) => toAppNotification(viewer, notice))
      .filter((item): item is AppNotification => item !== null),
    nextCursor: page.data.nextCursor,
  };
}

/**
 * Marks up to 50 notices read, all or none: Core refuses the whole batch with a
 * 404 when one id is not the reader's, and changes nothing.
 */
export async function markRead(viewer: ScopedViewer, ids: readonly string[]): Promise<null> {
  if (mockDataEnabled()) {
    markNotificationsRead(viewer, ids);
    return null;
  }
  await proxyJson<unknown>("/notifications/read", {
    ...(await upstreamAuth(viewer)),
    method: "POST",
    body: JSON.stringify({ notificationIds: ids }),
  });
  return null;
}
