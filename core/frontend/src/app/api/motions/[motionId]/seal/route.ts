import { withScope } from "@/lib/api/handler";
import { sealMotion } from "@/lib/mock/store";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return withScope((viewer) => sealMotion(viewer, motionId));
}
