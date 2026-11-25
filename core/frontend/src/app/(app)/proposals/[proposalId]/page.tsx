import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readProposal } from "@/lib/api/reads";
import { RenderedQueries } from "@/components/rendered-queries";

import { ProposalDetailScreen } from "./proposal-detail-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function ProposalDetailPage({
  params,
}: {
  params: Promise<{ proposalId: string }>;
}) {
  const { proposalId } = await params;
  const state = await prefetchForRender((viewer) => [
    { key: queryKeys.proposal(proposalId), read: () => readProposal(viewer, proposalId) },
  ]);

  return (
    <RenderedQueries queries={state}>
      <ProposalDetailScreen params={params} />
    </RenderedQueries>
  );
}
