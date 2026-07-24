import { PageShell } from "@/components/page-shell";

export default async function MotionDetailPage({
  params,
}: {
  params: Promise<{ motionId: string }>;
}) {
  const { motionId } = await params;
  return <PageShell title={`Motion ${motionId}`} />;
}
