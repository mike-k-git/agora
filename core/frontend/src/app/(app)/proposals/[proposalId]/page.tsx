import { PageShell } from "@/components/page-shell";

export default async function ProposalDetailPage({
  params,
}: {
  params: Promise<{ proposalId: string }>;
}) {
  const { proposalId } = await params;
  return <PageShell title={`Proposal ${proposalId}`} />;
}
