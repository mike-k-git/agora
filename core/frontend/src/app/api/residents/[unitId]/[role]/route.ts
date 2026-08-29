import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { UnitDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { ApiError, removeResident } from "@/lib/mock/store";

/**
 * `owner` and `tenant` are the only two seats a unit has, so they are path
 * segments rather than a body field: `DELETE .../u-3/tenant` reads as the
 * sentence it performs, and an unknown seat is a 404 before any handler runs.
 */
function parseRole(role: string): "owner" | "tenant" {
  if (role !== "owner" && role !== "tenant") {
    throw new ApiError(404, "A unit has an owner and a tenant, nothing else.");
  }
  return role;
}

/**
 * Ends somebody's tenure of a unit.
 *
 * Still addressed by seat, and still pointed at a route Core does not serve —
 * ending a membership upstream is `PATCH /memberships/{id}` with a `validTo`,
 * which needs the membership id rather than a role. That is the next change;
 * the demo store works today.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ unitId: string; role: string }> },
) {
  const { unitId, role } = await params;

  return withScope(async (viewer) => {
    const seat = parseRole(role);
    if (mockDataEnabled()) return removeResident(viewer, unitId, seat);

    return proxyJson<UnitDetail>(`/units/${encodeURIComponent(unitId)}/${seat}`, {
      ...(await upstreamAuth(viewer)),
      method: "DELETE",
    });
  });
}
