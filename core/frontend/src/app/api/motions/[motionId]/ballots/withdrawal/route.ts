import { handleWithdraw } from "@/lib/api/ballots";

/**
 * Withdraws a unit's ballot on an open motion.
 *
 * A POST with the unit in its body, though Core's route is a DELETE with it in the path:
 * a path ends up in the access log of nginx, and from there in the stored logs.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;
  return handleWithdraw(request, motionId);
}
