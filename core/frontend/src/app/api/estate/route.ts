import { fetchEstateSummary, readableBuildings } from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { estateSummary } from "@/lib/mock/store";

/**
 * The administrative state of the buildings this session administers, counted.
 *
 * Separate from `/api/dashboard` on purpose. That route is governance-shaped —
 * motions, proposals, notifications — and Core serves none of it, so it answers
 * `501` and will keep doing so until those endpoints exist. This one is
 * assembled from endpoints that do exist, so it answers now, and a dashboard
 * that asks for both shows what it has instead of nothing at all.
 *
 * `readableBuildings` is the same gate the directory uses: these counts are the
 * directory summed, and they are administrative information.
 */
export async function GET() {
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return estateSummary(viewer);

    return fetchEstateSummary(readableBuildings(viewer), await upstreamAuth(viewer));
  });
}
