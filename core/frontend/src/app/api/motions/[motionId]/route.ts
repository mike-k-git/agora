import { noStore, withScope } from "@/lib/api/handler";
import { readMotion, saveMotionDraft } from "@/lib/api/motions";

/** A motion in another building comes back as 404, so ids reveal nothing. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return noStore(await withScope((viewer) => readMotion(viewer, motionId)));
}

/** Saves part of a draft. The body is checked against Core's contract, not trusted. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  const body: unknown = await request.json().catch(() => null);

  return noStore(await withScope((viewer) => saveMotionDraft(viewer, motionId, body)));
}
