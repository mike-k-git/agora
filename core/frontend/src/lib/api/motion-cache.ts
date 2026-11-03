import type { QueryClient } from "@tanstack/react-query";

import { ApiClientError, queryKeys } from "@/lib/api/client";

/** Every list and detail of motions, so a write cannot leave one of them stale. */
const ALL_MOTIONS = ["motions"];

export function invalidateAfterMotionWrite(
  queryClient: Pick<QueryClient, "invalidateQueries">,
): void {
  queryClient.invalidateQueries({ queryKey: ALL_MOTIONS });
  queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
  queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
}

/**
 * Whether a failed write means the screen's copy may be wrong.
 *
 * A 409 says the motion moved on, and a 504 says the write may have committed.
 * Either way the answer is to read it again, never to send the write again.
 */
export function motionWriteNeedsReadBack(error: unknown): boolean {
  return error instanceof ApiClientError && (error.status === 409 || error.status === 504);
}

/** The one failure where a create has no id to read back. */
export function motionCreateOutcomeUnknown(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 504;
}
