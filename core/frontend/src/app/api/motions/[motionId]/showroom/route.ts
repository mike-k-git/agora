import { mockDataEnabled } from "@/lib/api/data-mode";
import { noStore, withScope } from "@/lib/api/handler";
import { t } from "@/lib/i18n";
import { ApiError, getMotion } from "@/lib/mock/store";

/**
 * Ballots, results and bylaw changes of a motion, for the demo only.
 *
 * Core serves none of them yet, so against Core this always says so. They have
 * their own contracts and their own work (#300 for ballots, #276 for results),
 * and they replace this route when they land.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const { motionId } = await params;

  return noStore(
    await withScope((viewer) => {
      if (!mockDataEnabled()) throw new ApiError(501, t.motions.detail.votingNotAvailable);
      return getMotion(viewer, motionId);
    }),
  );
}
