import { withScope } from "@/lib/api/handler";
import { isLive, proxyJson, upstreamAuth } from "@/lib/api/upstream";
import type { ClauseDetail } from "@/lib/api/types";
import { getClause } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ clauseId: string }> },
) {
  const { clauseId } = await params;

  return withScope(async (viewer) => {
    if (isLive("bylaws")) {
      // A clause in another building must come back as 404, not 403 — the
      // backend has to agree, or this leaks which ids exist.
      return proxyJson<ClauseDetail>(
        `/bylaws/${encodeURIComponent(clauseId)}`,
        await upstreamAuth(viewer),
      );
    }
    return getClause(viewer, clauseId);
  });
}
