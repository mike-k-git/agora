import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readClauses } from "@/lib/api/reads";
import { RenderedQueries } from "@/components/rendered-queries";

import { BylawsScreen } from "./bylaws-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function BylawsPage() {
  // The screen opens without the repealed clauses.
  const state = await prefetchForRender((viewer) => [
    { key: queryKeys.bylaws(false), read: () => readClauses(viewer, false) },
  ]);

  return (
    <RenderedQueries queries={state}>
      <BylawsScreen />
    </RenderedQueries>
  );
}
