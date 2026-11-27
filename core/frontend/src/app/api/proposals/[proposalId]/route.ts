import { withScope } from "@/lib/api/handler";
import { readProposal } from "@/lib/api/reads";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ proposalId: string }> },
) {
  const { proposalId } = await params;

  return withScope((viewer) => readProposal(viewer, proposalId));
}
