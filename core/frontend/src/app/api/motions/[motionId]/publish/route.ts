import { noStore, withScope } from "@/lib/api/handler";
import { publishMotion } from "@/lib/api/motions";

/** Publishes a saved draft. It has no body of its own: the draft is what was saved. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return noStore(await withScope((viewer) => publishMotion(viewer, motionId)));
}
