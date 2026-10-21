import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { MotionDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { castVote } from "@/lib/mock/store";

/**
 * The unit is part of the request because the viewer may hold several in this
 * building, and each one carries its own ballot. Which of them a click meant is
 * not something the session can answer.
 *
 * That does not make it a client-supplied fact: the handler accepts the id only
 * after checking it against the motion's roster and the viewer's own tenures.
 * The rule this obeys is `docs/BACKEND-CONTRACT.md` §3.2 — the browser never
 * names a *building*; naming a unit it holds and the server verifies is a
 * different thing.
 */
const voteSchema = z.object({
  choice: z.enum(["YES", "NO", "ABSTAIN"]),
  unitId: z.string().min(1),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return withScope(async (viewer) => {
    const { choice, unitId } = await parseBody(request, voteSchema);
    if (mockDataEnabled()) return castVote(viewer, motionId, choice, unitId);

    // Core has no motions endpoint at all yet (`docs/BACKEND-CONTRACT.md` §2.2),
    // so this body is what the frontend will ask for rather than a shape that
    // has been agreed. The unit travels with the choice for the reason above.
    return proxyJson<MotionDetail>(`/motions/${encodeURIComponent(motionId)}/vote`, {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify({ choice, unitId }),
    });
  });
}
