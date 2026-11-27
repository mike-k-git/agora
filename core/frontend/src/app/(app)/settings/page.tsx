import { queryKeys } from "@/lib/api/client";
import { readSettings } from "@/lib/api/profile";
import { prefetchForRender, readForRender } from "@/lib/api/render";
import { readOrganizationRequests } from "@/lib/auth/organization-requests";
import { RenderedQueries } from "@/components/rendered-queries";

import { SettingsScreen } from "./settings-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function SettingsPage() {
  const [state, requests] = await Promise.all([
    prefetchForRender((viewer) => [
      { key: queryKeys.settings, read: () => readSettings(viewer) },
    ]),
    // Not a query: the building requests come through a Server Action.
    readForRender((_viewer, identity) => readOrganizationRequests(identity)),
  ]);

  return (
    <RenderedQueries queries={state}>
      <SettingsScreen requests={requests} />
    </RenderedQueries>
  );
}
