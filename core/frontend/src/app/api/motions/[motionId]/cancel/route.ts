import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { MotionDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { cancelMotion } from "@/lib/mock/store";

const cancelSchema = z.object({
  reason: z.string().min(10, "A cancellation reason of at least 10 characters is required."),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return withScope(async (viewer) => {
    const { reason } = await parseBody(request, cancelSchema);
    if (mockDataEnabled()) return cancelMotion(viewer, motionId, reason);

    // The reason is required rather than optional: a cancelled vote is a thing
    // that was taken away from people, and the record has to say why.
    return proxyJson<MotionDetail>(`/motions/${encodeURIComponent(motionId)}/cancel`, {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  });
}
