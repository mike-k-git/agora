import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import { reactToProposal } from "@/lib/mock/store";

const reactSchema = z.object({
  reaction: z.enum(["up", "down"]).nullable(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;
  return withSession(async (viewer) => {
    const { reaction } = await parseBody(request, reactSchema);
    return reactToProposal(viewer, proposalId, reaction);
  });
}
