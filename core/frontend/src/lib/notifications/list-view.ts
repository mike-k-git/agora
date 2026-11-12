import type { AppNotification, NotificationPage } from "@/lib/api/types";

/**
 * What the notifications page shows for the pages it has read so far.
 *
 * Core lists every building, and the BFF keeps only the ones in scope, so a page
 * can come back with no notices and still a cursor. "Load more" therefore follows
 * the cursor, not the list: an empty page with a next one is not "no
 * notifications yet".
 */
export function notificationListView(pages: readonly NotificationPage[] | undefined): {
  items: AppNotification[];
  empty: boolean;
  canLoadMore: boolean;
} {
  const items = pages?.flatMap((page) => page.items) ?? [];
  const canLoadMore = (pages?.at(-1)?.nextCursor ?? null) !== null;
  return { items, empty: pages !== undefined && items.length === 0 && !canLoadMore, canLoadMore };
}
