import { parseBody, withScope } from "@/lib/api/handler";
import {
  markReadBodySchema,
  markRead,
  notificationCursorSchema,
  readNotificationPage,
} from "@/lib/api/notifications";
import { ApiError } from "@/lib/mock/store";

/**
 * The second endpoint that spans buildings. A bell that only rang for the
 * building you happened to be looking at would not be a bell.
 *
 * `GET ?cursor=` reads one page, as Core pages it (#345).
 */
export async function GET(request: Request) {
  return withScope(async (viewer) => {
    const raw = new URL(request.url).searchParams.get("cursor");
    if (raw !== null && !notificationCursorSchema.safeParse(raw).success) {
      throw new ApiError(400, "The request contains invalid input.");
    }
    return readNotificationPage(viewer, raw);
  });
}

/** `POST {notificationIds}`: 1 to 50 ids, marked read together or not at all. */
export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const { notificationIds } = await parseBody(request, markReadBodySchema);
    return markRead(viewer, notificationIds);
  });
}
