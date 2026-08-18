import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { AppNotification } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "@/lib/mock/store";

const markReadSchema = z.object({
  /** Omit to mark every visible notification as read. */
  notificationId: z.string().nullable(),
});

/**
 * The second endpoint that spans buildings. A bell that only rang for the
 * building you happened to be looking at would not be a bell.
 */
export async function GET() {
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return listNotifications(viewer);

    return proxyJson<AppNotification[]>("/notifications", await upstreamAuth(viewer));
  });
}

export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const { notificationId } = await parseBody(request, markReadSchema);
    if (mockDataEnabled()) {
      return notificationId
        ? markNotificationRead(viewer, notificationId)
        : markAllNotificationsRead(viewer);
    }

    // One endpoint for both, with `null` meaning "all". Marking every notice
    // read is the common action and deserves one request, not one per notice.
    return proxyJson<AppNotification[]>("/notifications/read", {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify({ notificationId }),
    });
  });
}
