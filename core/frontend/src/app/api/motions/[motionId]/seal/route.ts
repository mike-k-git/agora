import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { MotionDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { sealMotion } from "@/lib/mock/store";

/**
 * Sealing is the one write that changes the rulebook: on a passing amendment
 * the clause is rewritten in the same transaction that records the result. The
 * frontend cannot do that half-way, which is why this is a single call and not
 * a tally followed by an edit.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return sealMotion(viewer, motionId);

    return proxyJson<MotionDetail>(`/motions/${encodeURIComponent(motionId)}/seal`, {
      ...(await upstreamAuth(viewer)),
      method: "POST",
    });
  });
}
