import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { ApiError, sealMotion } from "@/lib/mock/store";
import { getT } from "@/lib/i18n/server";

/**
 * The demo's way to end a vote, so its result screens have something to show.
 * Against Core there is no such call (#132): a routine closes each motion on time.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ motionId: string }> },
) {
  const t = await getT();
  const { motionId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return sealMotion(viewer, motionId);

    // Core seals at the closing time by itself, and no administrator can ask it to.
    throw new ApiError(501, t.motions.detail.votingNotAvailable);
  });
}
