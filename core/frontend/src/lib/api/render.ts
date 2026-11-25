import "server-only";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { withRenderCredential } from "@/lib/api/upstream";
import { getSession, peekLiveAccessToken } from "@/lib/auth/session";
import type { AuthIdentity } from "@/lib/api/types";
import { toScopedViewer, type ScopedViewer } from "@/lib/auth/viewer";

/**
 * One query a page fills on the server: the key its screen reads, and the same
 * read the Route Handler behind that key runs. `infinite` stores the answer as
 * the first page of a `useInfiniteQuery`.
 */
export type RenderQuery = {
  key: readonly unknown[];
  read: () => Promise<unknown>;
  infinite?: boolean;
};

/** A query answered for the first HTML, as `RenderedQueries` puts it in the cache. */
export type RenderedQuery = { key: readonly unknown[]; data: unknown };

/**
 * The query cache for the first HTML response of a signed-in page.
 *
 * The screens stay client components with their `useQuery` calls. What changes
 * is that their data is already in the cache when the server renders them, so
 * the HTML holds the content rather than a loading state, and the page can be
 * read with JavaScript off. With the cache filled, the browser does not ask
 * again until the data is stale (`staleTime` in `providers.tsx`).
 *
 * Each query is filled only when it can be had without a side effect. No
 * session, a token with less than a minute left (`peekLiveAccessToken`), or any
 * failure leaves that query out, and the screen loads it in the browser as
 * before: through the Route Handler, which refreshes, with its own loading and
 * error states. So this can only make the first paint fuller, never wrong.
 *
 * `queries` gets the viewer and the session, so a page asks only for what its
 * screen will show to this viewer: the same `enabled` conditions, read from the
 * same session the client tree is given.
 */
export async function prefetchForRender(
  queries: (viewer: ScopedViewer, identity: AuthIdentity) => RenderQuery[],
): Promise<RenderedQuery[]> {
  const context = await renderContext();
  if (!context) return [];

  const answered = await Promise.all(
    queries(context.viewer, context.identity).map(
      async ({ key, read, infinite }): Promise<RenderedQuery | null> => {
        try {
          const data = await withRenderCredential(context.auth, read);
          return { key, data: infinite ? { pages: [data], pageParams: [undefined] } : data };
        } catch {
          // Left out: the browser loads it, with its own error state.
          return null;
        }
      },
    ),
  );

  return answered.filter((query) => query !== null);
}

/**
 * One value for the first HTML response that does not live in the query cache,
 * under the same rules as `prefetchForRender`: null whenever it cannot be had
 * without a refresh, or fails.
 */
export async function readForRender<T>(
  read: (viewer: ScopedViewer, identity: AuthIdentity) => Promise<T>,
): Promise<T | null> {
  const context = await renderContext();
  if (!context) return null;
  try {
    return await withRenderCredential(context.auth, () =>
      read(context.viewer, context.identity),
    );
  } catch {
    return null;
  }
}

async function renderContext(): Promise<{
  identity: AuthIdentity;
  viewer: ScopedViewer;
  auth: { accessToken?: string };
} | null> {
  const identity = await getSession();
  if (!identity) return null;

  let viewer: ScopedViewer;
  try {
    viewer = toScopedViewer(identity);
  } catch {
    return null;
  }

  // The demo store needs no token. Core does, and only one that needs no refresh.
  if (mockDataEnabled()) return { identity, viewer, auth: {} };
  const accessToken = await peekLiveAccessToken();
  return accessToken ? { identity, viewer, auth: { accessToken } } : null;
}
