import { withScope } from "@/lib/api/handler";
import { isLive, proxyJson, upstreamAuth } from "@/lib/api/upstream";
import type { ClauseSummary } from "@/lib/api/types";
import { listClauses } from "@/lib/mock/store";

/**
 * Pilot for the backend cut-over: this is the shape every other route handler
 * takes when its domain goes live. The branch is the whole change — the client
 * wrapper, the query key and the page stay untouched.
 *
 * The building is never a query parameter. It comes from the session — one
 * building, or every building the current panel covers — and the backend is
 * expected to scope on the same basis.
 */
export async function GET(request: Request) {
  const includeRepealed =
    new URL(request.url).searchParams.get("includeRepealed") === "true";

  return withScope(async (viewer) => {
    if (isLive("bylaws")) {
      return proxyJson<ClauseSummary[]>(
        `/bylaws?includeRepealed=${includeRepealed}`,
        await upstreamAuth(viewer),
      );
    }
    return listClauses(viewer, includeRepealed);
  });
}
