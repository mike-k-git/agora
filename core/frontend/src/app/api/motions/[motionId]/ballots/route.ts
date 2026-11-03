import { handleCast } from "@/lib/api/ballots";

/** Casts or changes a unit's ballot on an open motion. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return handleCast(request, motionId);
}
