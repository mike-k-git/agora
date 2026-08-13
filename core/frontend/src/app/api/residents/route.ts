import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { UnitSummary } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { listUnits } from "@/lib/mock/store";

/**
 * `GET /units` and not `GET /organizations/{id}/units`: the building comes from
 * the session like everywhere else, and an administrator viewing "all
 * buildings" needs the units of every building the panel covers, which no
 * single-org path can express.
 */
export async function GET() {
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return listUnits(viewer);

    return proxyJson<UnitSummary[]>("/units", await upstreamAuth(viewer));
  });
}
