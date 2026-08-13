import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { MotionDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { castVote } from "@/lib/mock/store";

const voteSchema = z.object({
  choice: z.enum(["YES", "NO", "ABSTAIN"]),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return withScope(async (viewer) => {
    const { choice } = await parseBody(request, voteSchema);
    if (mockDataEnabled()) return castVote(viewer, motionId, choice);

    // Which unit the ballot belongs to is never sent: it comes from the
    // session on the far side, so a request cannot vote as someone else's unit.
    return proxyJson<MotionDetail>(`/motions/${encodeURIComponent(motionId)}/vote`, {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify({ choice }),
    });
  });
}
