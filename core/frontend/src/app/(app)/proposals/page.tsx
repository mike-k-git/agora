import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readProposals } from "@/lib/api/reads";
import { RenderedQueries } from "@/components/rendered-queries";

import { ProposalsScreen } from "./proposals-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function ProposalsPage() {
  // The screen opens on the open proposals.
  const state = await prefetchForRender((viewer) => [
    { key: queryKeys.proposals("open"), read: () => readProposals(viewer, "open") },
  ]);

  return (
    <RenderedQueries queries={state}>
      <ProposalsScreen />
    </RenderedQueries>
  );
}
