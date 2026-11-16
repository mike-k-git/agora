import "server-only";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { readMotion } from "@/lib/api/motions";
import { getSession, peekLiveAccessToken } from "@/lib/auth/session";
import { toScopedViewer } from "@/lib/auth/viewer";
import type { MotionView } from "@/lib/schemas/motion-draft";

/**
 * A motion for the first HTML response.
 *
 * Null whenever it cannot be had without a side effect or a guess: no session, a token
 * too close to expiry (a refresh needs a cookie write, and a render cannot make one),
 * or any failure at all. The page then loads as it did before server rendering: the
 * browser asks the Route Handler, which refreshes, and the screen shows its own loading
 * and error states. So this can only make the first paint fuller, never wrong.
 */
export async function readMotionForRender(motionId: string): Promise<MotionView | null> {
  const identity = await getSession();
  if (!identity) return null;

  // The demo store needs no token. Core does, and only one that needs no refresh.
  let auth: { accessToken?: string } = {};
  if (!mockDataEnabled()) {
    const accessToken = await peekLiveAccessToken();
    if (!accessToken) return null;
    auth = { accessToken };
  }

  try {
    return await readMotion(toScopedViewer(identity), motionId, auth);
  } catch {
    return null;
  }
}
