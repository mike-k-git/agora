import { PageShell } from "@/components/page-shell";

export default async function UnitDetailPage({
  params,
}: {
  params: Promise<{ unitId: string }>;
}) {
  const { unitId } = await params;
  return <PageShell title={`Unit ${unitId}`} />;
}
