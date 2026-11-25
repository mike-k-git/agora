import { queryKeys } from "@/lib/api/client";
import { prefetchForRender } from "@/lib/api/render";
import { readUnit, readUnits } from "@/lib/api/reads";
import { can } from "@/lib/auth/permissions";
import { RenderedQueries } from "@/components/rendered-queries";

import { UnitDetailScreen } from "./unit-detail-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function UnitDetailPage({
  params,
}: {
  params: Promise<{ unitId: string }>;
}) {
  const { unitId } = await params;
  const state = await prefetchForRender((viewer) =>
    can(viewer.role, "resident:view")
      ? [
          { key: queryKeys.unit(unitId), read: () => readUnit(viewer, unitId) },
          { key: queryKeys.units, read: () => readUnits(viewer) },
        ]
      : [],
  );

  return (
    <RenderedQueries queries={state}>
      <UnitDetailScreen params={params} />
    </RenderedQueries>
  );
}
