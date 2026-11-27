import { queryKeys } from "@/lib/api/client";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { prefetchForRender } from "@/lib/api/render";
import { readDashboard, readEstate } from "@/lib/api/reads";
import { RenderedQueries } from "@/components/rendered-queries";

import { DashboardScreen } from "./dashboard-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function DashboardPage() {
  // The same `enabled` rules as the screen: the estate for the admin panel, the
  // governance summary only from the demo store (Core serves none of it yet).
  const state = await prefetchForRender((viewer) => [
    ...(viewer.panel === "admin"
      ? [{ key: queryKeys.estate, read: () => readEstate(viewer) }]
      : []),
    ...(mockDataEnabled()
      ? [{ key: queryKeys.dashboard, read: () => readDashboard(viewer) }]
      : []),
  ]);

  return (
    <RenderedQueries queries={state}>
      <DashboardScreen />
    </RenderedQueries>
  );
}
