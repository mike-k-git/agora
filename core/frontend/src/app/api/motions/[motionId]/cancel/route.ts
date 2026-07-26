import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import { cancelMotion } from "@/lib/mock/store";

const cancelSchema = z.object({
  reason: z.string().min(10, "A cancellation reason of at least 10 characters is required."),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return withSession(async (viewer) => {
    const { reason } = await parseBody(request, cancelSchema);
    return cancelMotion(viewer, motionId, reason);
  });
}
