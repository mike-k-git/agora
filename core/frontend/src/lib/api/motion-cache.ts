import type { QueryClient } from "@tanstack/react-query";

import { ApiClientError, queryKeys } from "@/lib/api/client";
import type { Dictionary } from "@/lib/i18n";
import {
  toCoreMotionPatchBody,
  type CoreMotionPatchBody,
  type MotionDraftFormValues,
  type MotionView,
} from "@/lib/schemas/motion-draft";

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
 * Whether a write may have committed even though it did not visibly succeed.
 *
 * True on both hops. The BFF answers 504 when Core's answer was lost. The browser
 * sees status 0 when the BFF's answer was lost, a 2xx it could not read when the
 * answer was cut short, and another 5xx from whatever stands in between. 501 means
 * no route, and 503 is a refusal, so neither ran.
 */
export function motionOutcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  const { status } = error;
  if (status === 0 || (status >= 200 && status < 300)) return true;
  return status >= 500 && status !== 501 && status !== 503;
}

/**
 * Whether a failed write means the screen's copy may be wrong. A 409 says the motion
 * moved on, and an unknown outcome may have changed it. Either way the answer is to
 * read it again, never to send the write again.
 */
export function motionWriteNeedsReadBack(error: unknown): boolean {
  return motionOutcomeUnknown(error) || (error instanceof ApiClientError && error.status === 409);
}

/** What to say about a failed write to a motion whose id is known. */
export function motionWriteFailureMessage(error: Error, t: Dictionary): string {
  return motionOutcomeUnknown(error) ? t.motions.outcomeUnknown : error.message;
}

/**
 * What to say about a failed publish. Core answers the same 409 for an opening time
 * that has passed, a motion that has already moved on, and a stored draft it cannot
 * publish. Only the first can be seen from here: when the opening time is past, the
 * reader gets the timing rule; otherwise a 409 says only that the motion's state does
 * not allow it, and the page reads the motion back (`motionWriteNeedsReadBack`).
 */
export function motionPublishFailureMessage(error: Error, t: Dictionary, opensAtPassed: boolean): string {
  if (error instanceof ApiClientError && error.status === 409) {
    return opensAtPassed ? t.motions.form.publishRefused : t.motions.form.publishConflict;
  }
  return motionWriteFailureMessage(error, t);
}

/**
 * Saves a draft against the motion the form was filled from, however often it is
 * read back. The form keeps what was typed, so a patch computed against a newer copy
 * would count a colleague's change as this person undoing it, and overwrite it.
 * Null when nothing changed, because Core refuses an empty save.
 */
export function createDraftSaver<T>(
  baseline: MotionView,
  send: (motionId: string, body: CoreMotionPatchBody) => Promise<T>,
): (values: MotionDraftFormValues) => Promise<T | null> {
  return async (values) => {
    const body = toCoreMotionPatchBody(values, baseline);
    return body === null ? null : send(baseline.id, body);
  };
}
