import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readSearch } from "@/lib/api/reads";
import { MIN_QUERY_LENGTH } from "@/lib/search";
import { RenderedQueries } from "@/components/rendered-queries";

import { SearchScreen } from "./search-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  // The same query as the screen: the `q` parameter, trimmed, long enough.
  const { q } = await searchParams;
  const query = (typeof q === "string" ? q : "").trim();
  const state = await prefetchForRender((viewer) =>
    query.length >= MIN_QUERY_LENGTH
      ? [{ key: queryKeys.search(query), read: () => readSearch(viewer, query) }]
      : [],
  );

  return (
    <RenderedQueries queries={state}>
      <SearchScreen query={query} />
    </RenderedQueries>
  );
}
