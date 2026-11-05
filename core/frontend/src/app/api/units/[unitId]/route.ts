import { z } from "zod";

import {
  addUnitResident,
  deleteOrgUnit,
  fetchUnitDetail,
  readableBuildings,
} from "@/lib/api/core-units";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { en } from "@/lib/i18n/en";
import { inviteResidentSchema } from "@/lib/schemas/resident";
import { addResident, deleteUnit, getUnit } from "@/lib/mock/store";

/**
 * One unit of the resident directory.
 *
 * Core serves no `GET /units/{unitId}`, so this is assembled rather than
 * proxied — see `fetchUnitDetail`. The handler's own job is only to decide
 * which buildings the session is allowed to look in, which is the same rule the
 * directory uses and is therefore the same function.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getUnit(viewer, unitId);

    return fetchUnitDetail(
      readableBuildings(viewer),
      unitId,
      await upstreamAuth(viewer),
    );
  });
}

const addResidentBodySchema = inviteResidentSchema(en).extend({
  role: z.enum(["owner", "tenant"]),
});

/**
 * Adds somebody to this unit.
 *
 * One action, and deliberately not two. An administrator names a person and a
 * seat; whether that ends in a membership or an invitation depends on something
 * they should not have to know — whether the building has seen the address
 * before — so the handler decides and the response says which happened.
 *
 * It replaces `POST .../invites`, which named the slower of the two outcomes as
 * though it were the request. Withdrawing an invitation still lives there,
 * because that one really is about an invitation.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;

  return withScope(async (viewer) => {
    const input = await parseBody(request, addResidentBodySchema);
    if (mockDataEnabled()) return addResident(viewer, unitId, input);

    return addUnitResident(
      readableBuildings(viewer),
      unitId,
      input,
      await upstreamAuth(viewer),
    );
  });
}

/** Removes this unit. Answers its id: the unit itself no longer exists to send. */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;

  return withScope(async (viewer) => {
    if (mockDataEnabled()) deleteUnit(viewer, unitId);
    else await deleteOrgUnit(readableBuildings(viewer), unitId, await upstreamAuth(viewer));

    return { id: unitId };
  });
}
