import { queryKeys } from "@/lib/api/client";
import { readMotion } from "@/lib/api/motions";
import { prefetchForRender } from "@/lib/api/render";
import { can } from "@/lib/auth/permissions";
import { RenderedQueries } from "@/components/rendered-queries";

import { EditMotionScreen } from "./edit-motion-screen";

/**
 * Server-rendered: the screen's data is in the query cache before the HTML is
 * sent, so the page arrives complete and reads without JavaScript
 * (`src/lib/api/render.ts`). What cannot be read without a refresh loads in the
 * browser, as before.
 */
export default async function EditMotionPage({
  params,
}: {
  params: Promise<{ motionId: string }>;
}) {
  const { motionId } = await params;
  const state = await prefetchForRender((viewer) =>
    can(viewer.role, "motion:create")
      ? [{ key: queryKeys.motion(motionId), read: () => readMotion(viewer, motionId) }]
      : [],
  );

  return (
    <RenderedQueries queries={state}>
      <EditMotionScreen params={params} />
    </RenderedQueries>
  );
}
