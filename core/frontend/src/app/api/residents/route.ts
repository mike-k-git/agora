import { fetchOrgUnits } from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { byBuildingThen, compareRecordNumber } from "@/lib/api/ordering";
import type { UnitSummary } from "@/lib/api/types";
import { upstreamAuth } from "@/lib/api/upstream";
import { can, denialMessage, roleOf } from "@/lib/auth/permissions";
import { ApiError, listUnits } from "@/lib/mock/store";

/**
 * The resident directory, for one building or for every building the panel
 * covers.
 *
 * Core has no endpoint that answers this question. It cannot: it holds a token
 * and not a session, so it cannot tell which panel the viewer is standing in,
 * and for someone who administers one building and rents in two others there is
 * no answer that is right for both hats. That decision belongs here, where the
 * session is, and the fan-out below is what it looks like — one upstream read
 * per building the viewer actually administers.
 *
 * That is also why this is not `GET /organizations/{id}/units` proxied
 * straight through: the building is still never a request parameter
 * (`docs/BACKEND-CONTRACT.md` §3.2). The browser names no organization; this
 * handler derives the list from the session and the upstream path is an
 * implementation detail of the hop it makes on the viewer's behalf.
 */
export async function GET() {
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return listUnits(viewer);

    // Rights are held per building — an administrator of one is an ordinary
    // resident in every other — so the capability is resolved against each
    // membership rather than against `viewer.role`. In the all-buildings scope
    // `viewer.role` is the panel's coarse role (`roleOf` sees no membership and
    // answers "admin"), which would wave through buildings where this account
    // administers nothing.
    const managed = viewer.memberships.filter((m) =>
      can(roleOf(viewer.panel, m), "resident:view"),
    );

    // Nothing to read anywhere is a refusal, not an empty directory: an empty
    // list would tell a resident their building has no units in it.
    if (managed.length === 0) {
      throw new ApiError(403, denialMessage("resident:view"));
    }

    const auth = await upstreamAuth(viewer);
    const perBuilding = await Promise.all(
      managed.map((membership) => fetchOrgUnits(membership, auth)),
    );

    return byBuildingThen<UnitSummary>(perBuilding.flat(), (a, b) =>
      compareRecordNumber(a.unitNumber, b.unitNumber),
    );
  });
}
