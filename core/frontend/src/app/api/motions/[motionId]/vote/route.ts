import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import { castVote } from "@/lib/mock/store";

const voteSchema = z.object({
  choice: z.enum(["YES", "NO", "ABSTAIN"]),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return withSession(async (viewer) => {
    const { choice } = await parseBody(request, voteSchema);
    return castVote(viewer, motionId, choice);
  });
}
