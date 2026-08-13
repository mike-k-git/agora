import "server-only";

import type { AuthIdentity, Panel } from "@/lib/api/types";
import { coreLogin, coreMe, coreRegister } from "@/lib/auth/core-client";
import type { UpstreamCredential } from "@/lib/auth/session";
import {
  ApiError,
  authenticate,
  bridgeIdentityForEmail,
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
 * Whether memberships are still answered by the in-memory store.
 *
 * The backend authenticates but cannot yet say which buildings an account
 * belongs to — `GET /auth/me` returns an id and an email and nothing else. So
 * the bridge splits the identity in two: the backend decides *whether* the
 * password is right and issues the token, and the store supplies the
 * memberships, the display name and the panels.
 *
 * The consequence worth knowing: `userId` in the session is then the store's,
 * not the backend's. That is deliberate — in this mode every domain endpoint
 * is still answered by the store, and a backend id there would break every
 * lookup for the sake of a field nothing reads. When `GET /auth/me` grows
 * memberships (see `docs/BACKEND-CONTRACT.md` §1.1), this flag and the branch
 * below go away together.
 *
 * DEMO SCAFFOLDING — must not reach a deployment that accepts public sign-ups.
 * The bridge matches a store identity **by email**, and `POST /auth/register`
 * on Core is public and unverified. Against a fresh Core database, registering
 * a seeded demo address and signing in therefore hands over that demo account's
 * memberships and administrator rights. What makes it acceptable today is only
 * that the flag is off by default and no such deployment exists. Two ways out,
 * whichever comes first: bind bridge identities to pre-provisioned Core user
 * ids instead of emails, or close public registration wherever the bridge is
 * on. Delete the whole mechanism once §1.1 ships.
 */
function bridgeEnabled(): boolean {
  return process.env.AGORA_AUTH_BRIDGE === "1";
}

const coreAuthProvider: AuthProvider = {
  async login(email, password) {
    // A wrong password surfaces as ApiError(401) from the backend, which
    // `actions.ts` turns into the same message as any other refusal.
    const credential = await coreLogin(email, password);
    const user = await coreMe(credential.accessToken);

    const upstream: UpstreamCredential = {
      accessToken: credential.accessToken,
      expiresAt: Date.now() + credential.expiresIn * 1000,
    };

    if (!bridgeEnabled()) {
      throw new ApiError(
        501,
        withDeveloperHint(
          "Signing in is not finished on this deployment: your password was " +
            "accepted, but nothing can say which building you belong to yet.",
          "set AGORA_AUTH_BRIDGE=1 to resolve memberships from the demo store",
        ),
      );
    }

    const identity = bridgeIdentityForEmail(user.email);
    if (!identity) {
      throw new ApiError(
        403,
        "This account signed in, but the demo store has no buildings for it.",
      );
    }

    return { identity, upstream };
  },

  async register(email, password) {
    // No session follows. `POST /auth/register` creates a user with no
    // membership, so signing them in would land them in a shell with no
    // building — see `docs/BACKEND-CONTRACT.md` §1.4, which is a product
    // decision rather than a missing endpoint.
    await coreRegister(email, password);
  },

  // Both switches re-read memberships, and memberships come from the store for
  // as long as the bridge is on. They will point at the backend in the same
  // commit that removes the bridge.
  async setActiveOrganization(identity, orgId) {
    return switchOrganization(identity, orgId);
  },

  async setPanel(identity, panel) {
    return switchPanel(identity, panel);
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
