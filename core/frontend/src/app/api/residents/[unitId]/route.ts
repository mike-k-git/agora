import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { UnitDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { getUnit } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getUnit(viewer, unitId);

    return proxyJson<UnitDetail>(
      `/units/${encodeURIComponent(unitId)}`,
      await upstreamAuth(viewer),
    );
  });
}
