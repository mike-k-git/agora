import { handleReceipt } from "@/lib/api/motion-result";

/** Reads the receipt of one unit of the caller for a motion. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string; unitId: string }> },
) {
  const { motionId, unitId } = await params;
  return handleReceipt(motionId, unitId);
}
