import { withSession } from "@/lib/api/handler";
import { retrySeal } from "@/lib/mock/store";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return withSession((viewer) => retrySeal(viewer, motionId));
}
