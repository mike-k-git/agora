import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { ApiError, listActiveClauseOptions } from "@/lib/mock/store";

/**
 * Clauses of one building, for the create-motion form.
 *
 * The building is a query parameter here — the only place in the API where it
 * is. Everywhere else the building comes from the session or from the record
 * being acted on, but a form that can raise a motion in any building the
 * administrator covers has to say which one it means before it can offer a
 * list of clauses to amend.
 */
export async function GET(request: Request) {
  const orgId = new URL(request.url).searchParams.get("orgId");

  return withScope(async (viewer) => {
    if (!orgId) throw new ApiError(422, "orgId: choose a building first.");

    if (mockDataEnabled()) {
      return listActiveClauseOptions(viewer, orgId);
    }

    return proxyJson<{ id: string; label: string }[]>(
      `/bylaws/options?orgId=${encodeURIComponent(orgId)}`,
      await upstreamAuth(viewer),
    );
  });
}
