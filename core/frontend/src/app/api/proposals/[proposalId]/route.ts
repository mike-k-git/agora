import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { Proposal } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { getProposal } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getProposal(viewer, proposalId);

    return proxyJson<Proposal>(
      `/proposals/${encodeURIComponent(proposalId)}`,
      await upstreamAuth(viewer),
    );
  });
}
