import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readEstate } from "@/lib/api/reads";
import { can } from "@/lib/auth/permissions";
import { RenderedQueries } from "@/components/rendered-queries";

import { OrganizationSettingsScreen } from "./organization-settings-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function OrganizationSettingsPage() {
  const state = await prefetchForRender((viewer) =>
    can(viewer.role, "building:edit")
      ? [{ key: queryKeys.estate, read: () => readEstate(viewer) }]
      : [],
  );

  return (
    <RenderedQueries queries={state}>
      <OrganizationSettingsScreen />
    </RenderedQueries>
  );
}
