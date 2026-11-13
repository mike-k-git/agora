import { handleResult } from "@/lib/api/motion-result";

/** Reads the sealed result of a motion. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return handleResult(motionId);
}
