import { HydrationBoundary, QueryClient, dehydrate } from "@tanstack/react-query";

import type { RenderedQuery } from "@/lib/api/render";

/**
 * Puts what the server read into the query cache of the client tree below.
 *
 * A server component: the cache is built for this one response and handed over
 * through `HydrationBoundary`, so the screens' `useQuery` calls find their data
 * on the first render, in the HTML and after hydration alike.
 */
export function RenderedQueries({
  queries,
  children,
}: {
  queries: RenderedQuery[];
  children: React.ReactNode;
}) {
  const queryClient = new QueryClient();
  for (const { key, data } of queries) queryClient.setQueryData(key, data);

  return <HydrationBoundary state={dehydrate(queryClient)}>{children}</HydrationBoundary>;
}
