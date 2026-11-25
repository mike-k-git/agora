import { MotionDetail } from "@/components/motions/motion-detail";
import { RenderedQueries } from "@/components/rendered-queries";
import { queryKeys } from "@/lib/api/client";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { readMotionForRender } from "@/lib/api/motion-render";
import { prefetchForRender, type RenderedQuery } from "@/lib/api/render";
import { getMotion } from "@/lib/mock/store";

/**
 * Server-rendered: when the server can read the motion without refreshing the session,
 * it goes into the query cache here, so the first HTML holds it and the screen starts
 * from it. When it cannot, the screen loads it in the browser, as before.
 *
 * The demo store also shows what a vote means and the attachment, from its own read
 * (`/api/motions/{id}/showroom`), so that one is filled here too.
 */
export default async function MotionDetailPage({
  params,
}: {
  params: Promise<{ motionId: string }>;
}) {
  const { motionId } = await params;
  const [motion, showroom] = await Promise.all([
    readMotionForRender(motionId),
    prefetchForRender((viewer) =>
      mockDataEnabled()
        ? [{ key: queryKeys.motionShowroom(motionId), read: async () => getMotion(viewer, motionId) }]
        : [],
    ),
  ]);

  const queries: RenderedQuery[] = [
    ...(motion ? [{ key: queryKeys.motion(motionId), data: motion }] : []),
    ...showroom,
  ];

  return (
    <RenderedQueries queries={queries}>
      <MotionDetail motionId={motionId} />
    </RenderedQueries>
  );
}
