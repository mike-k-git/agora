import { HydrationBoundary, QueryClient, dehydrate } from "@tanstack/react-query";

import { MotionDetail } from "@/components/motions/motion-detail";
import { queryKeys } from "@/lib/api/client";
import { readMotionForRender } from "@/lib/api/motion-render";

/**
 * Server-rendered: when the server can read the motion without refreshing the session,
 * it goes into the query cache here, so the first HTML holds it and the screen starts
 * from it. When it cannot, the screen loads it in the browser, as before.
 */
export default async function MotionDetailPage({
  params,
}: {
  params: Promise<{ motionId: string }>;
}) {
  const { motionId } = await params;
  const motion = await readMotionForRender(motionId);

  const queryClient = new QueryClient();
  if (motion) queryClient.setQueryData(queryKeys.motion(motionId), motion);

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <MotionDetail motionId={motionId} />
    </HydrationBoundary>
  );
}
