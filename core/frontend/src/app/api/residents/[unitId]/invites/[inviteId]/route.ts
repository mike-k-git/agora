import { fetchUnitDetail, readableBuildings, revokeUnitInvite } from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { revokeInvite } from "@/lib/mock/store";

/**
 * Withdraws an invitation nobody has accepted yet.
 *
 * Answers the unit, not the invitation: the screen that revoked it shows the
 * unit, and re-reading it is what removes the row. Upstream the revoke returns
 * `204`, so the unit is read back afterwards.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ unitId: string; inviteId: string }> },
) {
  const { unitId, inviteId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return revokeInvite(viewer, unitId, inviteId);

    const buildings = readableBuildings(viewer);
    const auth = await upstreamAuth(viewer);

    await revokeUnitInvite(buildings, unitId, inviteId, auth);
    return fetchUnitDetail(buildings, unitId, auth);
  });
}
