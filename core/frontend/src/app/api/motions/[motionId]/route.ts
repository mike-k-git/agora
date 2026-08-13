import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { MotionDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { getMotion } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getMotion(viewer, motionId);

    // A motion in another building must come back as 404, not 403 — the
    // backend has to agree, or this leaks which ids exist.
    return proxyJson<MotionDetail>(
      `/motions/${encodeURIComponent(motionId)}`,
      await upstreamAuth(viewer),
    );
  });
}
