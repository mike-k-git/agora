import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readProposal } from "@/lib/api/reads";
import { can } from "@/lib/auth/permissions";
import { RenderedQueries } from "@/components/rendered-queries";

import { NewMotionScreen } from "./new-motion-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function NewMotionPage({
  searchParams,
}: {
  searchParams: Promise<{ fromProposal?: string | string[] }>;
}) {
  // A motion drafted from a proposal starts from that proposal's text.
  const { fromProposal } = await searchParams;
  const state = await prefetchForRender((viewer) =>
    typeof fromProposal === "string" && fromProposal !== "" && can(viewer.role, "motion:create")
      ? [{ key: queryKeys.proposal(fromProposal), read: () => readProposal(viewer, fromProposal) }]
      : [],
  );

  return (
    <RenderedQueries queries={state}>
      <NewMotionScreen />
    </RenderedQueries>
  );
}
