import {
  endUnitMembership,
  fetchUnitDetail,
  readableBuildings,
} from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { endMembership } from "@/lib/mock/store";

/**
 * Ends somebody's tenure of a unit.
 *
 * Addressed by membership rather than by seat, which is what replaced
 * `DELETE /api/residents/{unitId}/{role}`. A seat assumed one owner and one
 * tenant; upstream a unit can hold more than one active membership of a role,
 * so "remove the owner" is not a question with a single answer. The tenure
 * being ended is named.
 *
 * `DELETE` here, `PATCH validTo` upstream: from the caller's side the tenure
 * stops, and the record of it deliberately does not.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ unitId: string; membershipId: string }> },
) {
  const { unitId, membershipId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return endMembership(viewer, unitId, membershipId);

    const buildings = readableBuildings(viewer);
    const auth = await upstreamAuth(viewer);

    await endUnitMembership(buildings, unitId, membershipId, auth);
    return fetchUnitDetail(buildings, unitId, auth);
  });
}
