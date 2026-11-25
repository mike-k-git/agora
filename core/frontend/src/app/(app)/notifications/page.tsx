import { queryKeys } from "@/lib/api/client";
import { readNotificationPage } from "@/lib/api/notifications";
import { prefetchForRender } from "@/lib/api/render";
import { RenderedQueries } from "@/components/rendered-queries";

import { NotificationsScreen } from "./notifications-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function NotificationsPage() {
  const state = await prefetchForRender((viewer) => [
    {
      key: queryKeys.notificationPages,
      read: () => readNotificationPage(viewer, null),
      infinite: true,
    },
  ]);

  return (
    <RenderedQueries queries={state}>
      <NotificationsScreen />
    </RenderedQueries>
  );
}
