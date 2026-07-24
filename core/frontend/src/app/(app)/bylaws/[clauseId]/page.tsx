import { PageShell } from "@/components/page-shell";

export default async function ClauseDetailPage({
  params,
}: {
  params: Promise<{ clauseId: string }>;
}) {
  const { clauseId } = await params;
  return <PageShell title={`Clause ${clauseId}`} />;
}
