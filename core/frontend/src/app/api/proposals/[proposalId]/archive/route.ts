import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import { archiveProposal } from "@/lib/mock/store";

const archiveSchema = z.object({
  reason: z.string().min(10, "An archive reason of at least 10 characters is required."),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;
  return withSession(async (viewer) => {
    const { reason } = await parseBody(request, archiveSchema);
    return archiveProposal(viewer, proposalId, reason);
  });
}
