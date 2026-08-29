import { fetchUnitDetail, readableBuildings } from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { getUnit } from "@/lib/mock/store";

/**
 * One unit of the resident directory.
 *
 * Core serves no `GET /units/{unitId}`, so this is assembled rather than
 * proxied — see `fetchUnitDetail`. The handler's own job is only to decide
 * which buildings the session is allowed to look in, which is the same rule the
 * directory uses and is therefore the same function.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getUnit(viewer, unitId);

    return fetchUnitDetail(
      readableBuildings(viewer),
      unitId,
      await upstreamAuth(viewer),
    );
  });
}
