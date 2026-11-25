import { queryKeys } from "@/lib/api/client";
import { listMotionPage } from "@/lib/api/motions";
import { prefetchForRender } from "@/lib/api/render";
import { activeMembership } from "@/lib/api/types";
import { RenderedQueries } from "@/components/rendered-queries";

import { MotionsScreen } from "./motions-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function MotionsPage() {
  // The screen opens on the active tab of the building in use. With every
  // building selected it asks which one first, so there is nothing to read.
  const state = await prefetchForRender((viewer, identity) => {
    const building = activeMembership(identity);
    if (!building) return [];
    return [
      {
        key: queryKeys.motions(building.orgId, "active"),
        read: () =>
          listMotionPage(viewer, { organizationId: building.orgId, scope: "active" }),
        infinite: true,
      },
    ];
  });

  return (
    <RenderedQueries queries={state}>
      <MotionsScreen />
    </RenderedQueries>
  );
}
