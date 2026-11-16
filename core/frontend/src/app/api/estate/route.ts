import {
  fetchEstateSummary,
  readableBuildings,
  updateOrganization,
} from "@/lib/api/core-units";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { membershipFor } from "@/lib/auth/viewer";
import { en } from "@/lib/i18n/en";
import { updateBuildingSchema } from "@/lib/schemas/resident";
import { estateSummary, updateBuilding } from "@/lib/mock/store";

/**
 * The administrative state of the buildings this session administers, counted.
 *
 * Separate from `/api/dashboard` on purpose. That route is governance-shaped —
 * motions, proposals, notifications — and Core serves none of it, so it answers
 * `501` and will keep doing so until those endpoints exist. This one is
 * assembled from endpoints that do exist, so it answers now, and a dashboard
 * that asks for both shows what it has instead of nothing at all.
 *
 * `readableBuildings` is the same gate the directory uses: these counts are the
 * directory summed, and they are administrative information.
 */
export async function GET() {
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return estateSummary(viewer);

    return fetchEstateSummary(readableBuildings(viewer), await upstreamAuth(viewer));
  });
}

/**
 * Renames a building, or corrects where it is.
 *
 * The building is named in the body, which is the same exception §3.2 allows
 * for creating a unit: the session may be pointed at every building at once, so
 * the one being edited has to be said out loud. `membershipFor` turns that name
 * into a membership of the viewer's own before anything is written, so the id
 * is a request rather than a grant.
 */
export async function PATCH(request: Request) {
  return withScope(async (viewer) => {
    const { orgId, ...changes } = await parseBody(request, updateBuildingSchema(en));
    if (mockDataEnabled()) return updateBuilding(viewer, orgId, changes);

    const membership = membershipFor(viewer, orgId, "building:edit");
    return updateOrganization(membership, changes, await upstreamAuth(viewer));
  });
}
