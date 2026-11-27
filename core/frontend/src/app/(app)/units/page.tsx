import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readUnits } from "@/lib/api/reads";
import { can } from "@/lib/auth/permissions";
import { RenderedQueries } from "@/components/rendered-queries";

import { ResidentsScreen } from "./units-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function ResidentsPage() {
  const state = await prefetchForRender((viewer) =>
    can(viewer.role, "resident:view")
      ? [{ key: queryKeys.units, read: () => readUnits(viewer) }]
      : [],
  );

  return (
    <RenderedQueries queries={state}>
      <ResidentsScreen />
    </RenderedQueries>
  );
}
