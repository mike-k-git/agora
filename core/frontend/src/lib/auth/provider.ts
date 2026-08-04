import "server-only";

import type { AuthIdentity, Panel } from "@/lib/api/types";
import { authenticate, switchOrganization, switchPanel } from "@/lib/mock/store";

/**
 * Everything the app needs in order to know who the viewer is.
 *
 * This interface exists so that `src/lib/auth/actions.ts` never imports the
 * in-memory store directly. Swapping in the real backend means writing a
 * second implementation of these three methods and exporting it below —
 * the Server Actions, the session cookie and every component stay as they are.
 *
 * What the backend implementation will have to do differently:
 *
 *   `login`  — POST credentials, receive the backend's access/refresh tokens,
 *              then call its `/session` endpoint to get memberships. The
 *              tokens are stored alongside the identity in this app's own
 *              httpOnly cookie; they never reach the browser's JavaScript.
 *
 *   `setActiveOrganization` — the membership check must stay server-side, but
 *              it moves to the backend, which is the only place that can be
 *              trusted about who belongs where.
 *
 *   `resolveIdentity` — re-reads memberships so that a change made elsewhere
 *              (a unit sold, administrator rights granted) reaches an open
 *              session without a re-login.
 */
export type AuthProvider = {
  /** Returns the identity for valid credentials, or null. */
  login(email: string, password: string): Promise<AuthIdentity | null>;

  /**
   * Re-resolves the identity against a different building. Must reject
   * buildings the account does not belong to — the switcher is a client
   * control and cannot be trusted.
   */
  setActiveOrganization(identity: AuthIdentity, orgId: string): Promise<AuthIdentity>;

  /**
   * Re-resolves the identity in the other panel. Must reject a panel the
   * account cannot act in, for the same reason as above, and must re-read
   * rights rather than carrying the previous session's over.
   */
  setPanel(identity: AuthIdentity, panel: Panel): Promise<AuthIdentity>;
};

/**
 * Backed by `src/lib/mock/store.ts`. Data lives in the Next process, so a
 * restart resets the demo — acceptable while there is no backend.
 */
const mockAuthProvider: AuthProvider = {
  async login(email, password) {
    return authenticate(email, password);
  },

  async setActiveOrganization(identity, orgId) {
    return switchOrganization(identity, orgId);
  },

  async setPanel(identity, panel) {
    return switchPanel(identity, panel);
  },
};

/**
 * Auth is deliberately all-or-nothing rather than per-domain like the data
 * endpoints: a half-migrated login would mean two sources of truth about who
 * the viewer is. Point this at the backend implementation in one commit.
 */
export const authProvider: AuthProvider = mockAuthProvider;
