import { z } from "zod";

import { parseBody, withScope } from "@/lib/api/handler";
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
  return withScope((viewer) => listNotifications(viewer));
}

export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const { notificationId } = await parseBody(request, markReadSchema);
    return notificationId
      ? markNotificationRead(viewer, notificationId)
      : markAllNotificationsRead(viewer);
  });
}
