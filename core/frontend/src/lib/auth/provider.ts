import "server-only";

import type { AuthIdentity, Panel } from "@/lib/api/types";
import { coreLogin, coreMe, coreRegister } from "@/lib/auth/core-client";
import type { UpstreamCredential } from "@/lib/auth/session";
import {
  ApiError,
  authenticate,
  switchOrganization,
  switchPanel,
} from "@/lib/mock/store";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withDeveloperHint } from "@/lib/api/upstream";

/**
 * The result of signing in: who the viewer is, and the credential this app
 * will use on their behalf when talking to the Core backend.
 *
 * `upstream` is null for the in-memory provider, which has no backend to hold
 * a credential for.
 */
export type Authenticated = {
  identity: AuthIdentity;
  upstream: UpstreamCredential | null;
};

/**
 * Everything the app needs in order to know who the viewer is.
 *
 * This interface exists so that `src/lib/auth/actions.ts` never talks to a
 * store or an HTTP client directly. Swapping providers is the export at the
 * bottom of this file — the Server Actions, the session cookie and every
 * component stay as they are.
 */
export type AuthProvider = {
  /** Returns the identity for valid credentials, or null. */
  login(email: string, password: string): Promise<Authenticated | null>;

  /**
   * Creates an account. Deliberately returns nothing: registration does not
   * start a session, because the new account has no building yet and would
   * arrive at a shell with nothing in it. The person is sent to sign in once
   * an administrator has given them a unit.
   */
  register(email: string, password: string): Promise<void>;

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
    const identity = authenticate(email, password);
    return identity ? { identity, upstream: null } : null;
  },

  async register() {
    // The demo store is a fixed cast of residents with fixed units, and an
    // account it cannot place in a building would be an account that can sign
    // in and see nothing. Refusing says that; inventing a seventh resident
    // would make the demo lie about what registration does.
    throw new ApiError(
      501,
      withDeveloperHint(
        "Accounts cannot be created in the demo. Sign in with one of the " +
          "accounts listed on the sign-in page.",
        "registration needs the Core backend: unset USE_MOCK_DATA",
      ),
    );
  },

  async setActiveOrganization(identity, orgId) {
    return switchOrganization(identity, orgId);
  },

  async setPanel(identity, panel) {
    return switchPanel(identity, panel);
  },
};

/**
 * Backed by the Core backend, and by nothing else.
 *
 * The identity is exactly what Core will vouch for. Today that is an id and an
 * email — `GET /auth/me` returns no name and no memberships — so every account
 * that signs in here arrives belonging to no building, and `src/proxy.ts` sends
 * it to `routes.welcome`.
 *
 * That is the honest state of the product, not a defect to work around. An
 * earlier version filled the gap from the demo store, matched by email; since
 * `POST /auth/register` on Core is public and unverified, registering a seeded
 * demo address was enough to be handed that account's administrator rights.
 * Guessing an email is not authorisation, so the mechanism is gone. Memberships
 * now come from Core or they do not come at all.
 *
 * `docs/BACKEND-CONTRACT.md` §1.1 is what makes this provider return a session
 * that can reach the app.
 */
const coreAuthProvider: AuthProvider = {
  async login(email, password) {
    // A wrong password surfaces as ApiError(401) from the backend, which
    // `actions.ts` turns into the same message as any other refusal.
    const credential = await coreLogin(email, password);
    const user = await coreMe(credential.accessToken);

    const upstream: UpstreamCredential = {
      accessToken: credential.accessToken,
      expiresAt: Date.now() + credential.expiresIn * 1000,
      refreshToken: credential.refreshToken,
      refreshExpiresAt: Date.parse(credential.refreshExpiresAt),
    };

    // `panel` has to be one of two values even when neither applies yet.
    // "resident" is the harmless default: it grants nothing on its own, since
    // every capability is resolved against a membership and there are none.
    const identity: AuthIdentity = {
      userId: user.id,
      name: null,
      email: user.email,
      panel: "resident",
      activeOrgId: null,
      memberships: [],
    };

    return { identity, upstream };
  },

  async register(email, password) {
    // No session follows. `POST /auth/register` creates a user with no
    // membership; signing them straight in would land them on the welcome page
    // having never asked for an account they cannot yet use. They sign in when
    // they choose to — see `docs/BACKEND-CONTRACT.md` §1.4.
    await coreRegister(email, password);
  },

  // Both switches re-resolve against memberships, which only Core can supply.
  // Until it does, there is nothing to switch between and saying so plainly
  // beats re-issuing a cookie that changes nothing.
  async setActiveOrganization() {
    throw new ApiError(
      501,
      withDeveloperHint(
        "Switching buildings is not available yet.",
        "GET /auth/me returns no memberships — see docs/BACKEND-CONTRACT.md §1.1",
      ),
    );
  },

  async setPanel() {
    throw new ApiError(
      501,
      withDeveloperHint(
        "Switching panels is not available yet.",
        "GET /auth/me returns no memberships — see docs/BACKEND-CONTRACT.md §1.1",
      ),
    );
  },
};

/**
 * Who decides whether a password is right.
 *
 * Tied to the same switch as the data endpoints, and all-or-nothing on purpose:
 * a half-migrated login would mean two sources of truth about who the viewer
 * is, which is not a partial migration but a bug with two answers.
 *
 * The default direction is the safety property. Selecting the backend unless
 * mock data was explicitly asked for means a missing or misspelled variable
 * produces a login that *fails*, not one that quietly accepts the demo accounts
 * — those are published on the sign-in page, so falling back to them on a
 * misconfigured deployment would be an open door, not a fallback.
 */
export const authProvider: AuthProvider = mockDataEnabled()
  ? mockAuthProvider
  : coreAuthProvider;
