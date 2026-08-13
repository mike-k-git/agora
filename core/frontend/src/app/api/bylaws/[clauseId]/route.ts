import { withScope } from "@/lib/api/handler";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import type { ClauseDetail } from "@/lib/api/types";
import { getClause } from "@/lib/mock/store";
import { mockDataEnabled } from "@/lib/api/data-mode";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ clauseId: string }> },
) {
  const { clauseId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) {
      return getClause(viewer, clauseId);
    }

    // A clause in another building must come back as 404, not 403 — the
    // backend has to agree, or this leaks which ids exist.
    return proxyJson<ClauseDetail>(
      `/bylaws/${encodeURIComponent(clauseId)}`,
      await upstreamAuth(viewer),
    );
  });
}
