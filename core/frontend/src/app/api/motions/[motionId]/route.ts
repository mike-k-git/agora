import { withSession } from "@/lib/api/handler";
import { getMotion } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return withSession((viewer) => getMotion(viewer, motionId));
}
