import { z } from "zod";

import { createUnitInvite, readableBuildings } from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { inviteResidentSchema } from "@/lib/schemas/resident";
import { createInvite } from "@/lib/mock/store";

const inviteBodySchema = inviteResidentSchema.extend({
  role: z.enum(["owner", "tenant"]),
});

/**
 * Invites somebody to this unit.
 *
 * This replaces what used to be `PUT /api/residents/{unitId}/{role}` — an
 * assignment, addressed to a seat. Core has no way to perform one: placing a
 * person directly needs a `userId`, and no endpoint turns an email into one.
 * The invitation is what an administrator can actually do, and the person
 * accepts it themselves.
 *
 * The response carries the claim credential, which upstream is returned exactly
 * once. The caller must show it immediately; there is no way to ask for it
 * again.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;

  return withScope(async (viewer) => {
    const input = await parseBody(request, inviteBodySchema);
    if (mockDataEnabled()) return createInvite(viewer, unitId, input);

    return createUnitInvite(
      readableBuildings(viewer),
      unitId,
      input,
      await upstreamAuth(viewer),
    );
  });
}
