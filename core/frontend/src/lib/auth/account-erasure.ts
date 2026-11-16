import "server-only";

import { ZodError } from "zod";

import { UpstreamUnreachableError } from "@/lib/api/upstream";
import { en as t } from "@/lib/i18n/en";
import { ApiError, ErasureRefusedError } from "@/lib/mock/store";

/**
 * What to tell someone whose erasure did not visibly finish.
 *
 * Without an answer the account may already be gone, or may be untouched. Saying
 * "failed" could leave someone believing their data is still there when it is not,
 * and only a sign-in that works proves anything, so that is all the message offers.
 */
export function describeErasureFailure(error: unknown): string | null {
  // Core gives the same refusal for a wrong password and for losing to another
  // erasure, so this says neither that the password was wrong nor that nothing changed.
  if (error instanceof ErasureRefusedError) return t.settings.deleteRefused;
  if (error instanceof ApiError && error.status === 400) return t.settings.deleteRefused;

  if (error instanceof UpstreamUnreachableError) return t.settings.deleteOutcomeUnknown;
  if (error instanceof ZodError) return t.settings.deleteOutcomeUnknown;

  if (error instanceof ApiError) {
    // A 503 from Core is a refusal, and a 501 means no erasure ran. Other 5xx
    // answers may follow a commit.
    const certain = error.status < 500 || error.status === 501 || error.status === 503;
    return certain ? error.message : t.settings.deleteOutcomeUnknown;
  }

  return null;
}
