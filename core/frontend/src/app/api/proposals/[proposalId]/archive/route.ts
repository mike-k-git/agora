import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { Proposal } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { archiveProposal } from "@/lib/mock/store";

const archiveSchema = z.object({
  reason: z.string().min(10, "An archive reason of at least 10 characters is required."),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;

  return withScope(async (viewer) => {
    const { reason } = await parseBody(request, archiveSchema);
    if (mockDataEnabled()) return archiveProposal(viewer, proposalId, reason);

    return proxyJson<Proposal>(
      `/proposals/${encodeURIComponent(proposalId)}/archive`,
      {
        ...(await upstreamAuth(viewer)),
        method: "POST",
        body: JSON.stringify({ reason }),
      },
    );
  });
}
