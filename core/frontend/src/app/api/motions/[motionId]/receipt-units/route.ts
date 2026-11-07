import { handleReceiptUnits } from "@/lib/api/motion-result";

/** Lists the units of the caller that have a receipt for a motion. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return handleReceiptUnits(motionId);
}
