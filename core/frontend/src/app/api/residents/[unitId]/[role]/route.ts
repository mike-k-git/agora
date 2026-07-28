import { parseBody, withScope } from "@/lib/api/handler";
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
    const { email } = await parseBody(request, assignResidentSchema);
    return assignResident(viewer, unitId, parseRole(role), email);
  });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ unitId: string; role: string }> },
) {
  const { unitId, role } = await params;
  return withScope((viewer) => removeResident(viewer, unitId, parseRole(role)));
}
