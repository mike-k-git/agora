import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { UnitDetail } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { assignResidentSchema } from "@/lib/schemas/resident";
import { ApiError, assignResident, removeResident } from "@/lib/mock/store";

/**
 * `owner` and `tenant` are the only two seats a unit has, so they are path
 * segments rather than a body field: `PUT .../u-3/tenant` reads as the sentence
 * it performs, and an unknown seat is a 404 before any handler runs.
 */
function parseRole(role: string): "owner" | "tenant" {
  if (role !== "owner" && role !== "tenant") {
    throw new ApiError(404, "A unit has an owner and a tenant, nothing else.");
  }
  return role;
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ unitId: string; role: string }> },
) {
  const { unitId, role } = await params;

  return withScope(async (viewer) => {
    const seat = parseRole(role);
    const { email } = await parseBody(request, assignResidentSchema);
    if (mockDataEnabled()) return assignResident(viewer, unitId, seat, email);

    // The seat is addressed, not created: assigning it twice is the same
    // request twice, hence PUT. An email with no account is expected to raise
    // an invite upstream rather than fail — see `docs/BACKEND-CONTRACT.md` §2.1.
    return proxyJson<UnitDetail>(
      `/units/${encodeURIComponent(unitId)}/${seat}`,
      {
        ...(await upstreamAuth(viewer)),
        method: "PUT",
        body: JSON.stringify({ email }),
      },
    );
  });
}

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
