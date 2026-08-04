import { withScope } from "@/lib/api/handler";
import { getProposal } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;
  return withScope((viewer) => getProposal(viewer, proposalId));
}
