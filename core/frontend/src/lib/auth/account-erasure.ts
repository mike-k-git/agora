import "server-only";

import { ZodError } from "zod";

import { UpstreamUnreachableError } from "@/lib/api/upstream";
import { t } from "@/lib/i18n";
import { ApiError, PasswordRefusedError } from "@/lib/mock/store";

/**
 * What to tell someone whose erasure did not visibly finish.
 *
 * Without an answer the account may already be gone, so the message says how to
 * find out. Saying "failed" here could leave someone believing their data is
 * still there, or still in use, when it is not.
 */
export function describeErasureFailure(error: unknown): string | null {
  // Core's 400 is a password its own rules refuse, so it cannot be the right one.
  if (error instanceof PasswordRefusedError) return t.settings.deleteWrongPassword;
  if (error instanceof ApiError && error.status === 400) return t.settings.deleteWrongPassword;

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
