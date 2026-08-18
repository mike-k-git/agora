import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { Proposal } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { reactToProposal } from "@/lib/mock/store";

const reactSchema = z.object({
  /** `null` withdraws the reaction — one per membership, changeable. */
  reaction: z.enum(["up", "down"]).nullable(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;

  return withScope(async (viewer) => {
    const { reaction } = await parseBody(request, reactSchema);
    if (mockDataEnabled()) return reactToProposal(viewer, proposalId, reaction);

    return proxyJson<Proposal>(
      `/proposals/${encodeURIComponent(proposalId)}/react`,
      {
        ...(await upstreamAuth(viewer)),
        method: "POST",
        body: JSON.stringify({ reaction }),
      },
    );
  });
}
