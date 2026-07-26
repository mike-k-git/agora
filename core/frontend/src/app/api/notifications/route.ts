import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "@/lib/mock/store";

const markReadSchema = z.object({
  /** Omit to mark every visible notification as read. */
  notificationId: z.string().nullable(),
});

export async function GET() {
  return withSession((viewer) => listNotifications(viewer));
}

export async function POST(request: Request) {
  return withSession(async (viewer) => {
    const { notificationId } = await parseBody(request, markReadSchema);
    return notificationId
      ? markNotificationRead(viewer, notificationId)
      : markAllNotificationsRead(viewer);
  });
}
