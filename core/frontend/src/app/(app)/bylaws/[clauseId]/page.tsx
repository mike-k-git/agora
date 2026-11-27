import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readClause } from "@/lib/api/reads";
import { RenderedQueries } from "@/components/rendered-queries";

import { ClauseDetailScreen } from "./clause-detail-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function ClauseDetailPage({
  params,
}: {
  params: Promise<{ clauseId: string }>;
}) {
  const { clauseId } = await params;
  const state = await prefetchForRender((viewer) => [
    { key: queryKeys.clause(clauseId), read: () => readClause(viewer, clauseId) },
  ]);

  return (
    <RenderedQueries queries={state}>
      <ClauseDetailScreen params={params} />
    </RenderedQueries>
  );
}
