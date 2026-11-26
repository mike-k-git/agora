import "server-only";

import type { AuthIdentity, OrgMembership, Panel } from "@/lib/api/types";
import { canUsePanel } from "@/lib/api/types";
import type { CoreOrganizationAccess } from "@/lib/auth/core-client";
import {
  coreClaimInvite,
  coreCreateOrganizationRequest,
  coreEraseAccount,
  coreExportAccount,
  coreListOwnOrganizationRequests,
  coreLogin,
  coreMe,
  coreRegister,
  coreWithdrawOrganizationRequest,
} from "@/lib/auth/core-client";
import { selectScope } from "@/lib/auth/identity";
import {
  currentRenderCredential,
  getUpstreamCredential,
  type UpstreamCredential,
} from "@/lib/auth/session";
import {
  ApiError,
  authenticate,
  claimInvite,
  createOrganizationRequest,
  eraseAccount,
  exportAccount,
  listOwnOrganizationRequests,
  refreshAccess,
  switchOrganization,
  switchPanel,
  switchUnit,
  withdrawOrganizationRequest,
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
   * Accepts an invitation and returns the identity it produced.
   *
   * The session changes shape here — an account with nothing gains a building,
   * a panel and a unit — so the caller has to re-issue the cookie. That is why
   * this is a provider method rather than an ordinary data route.
   */
  claimInvite(identity: AuthIdentity, token: string): Promise<AuthIdentity>;

  /**
   * Asks for a new building, for an account that may hold none yet: that is why
   * these three live here and not behind a building-scoped route. Each answers
   * the Core DTO unparsed, from either provider, and the caller maps it.
   */
  createOrganizationRequest(
    identity: AuthIdentity,
    body: { name: string; address: string | null },
  ): Promise<unknown>;

  /** The account's own requests, or null while Core serves no such route. */
  listOrganizationRequests(identity: AuthIdentity): Promise<unknown | null>;

  withdrawOrganizationRequest(identity: AuthIdentity, requestId: string): Promise<void>;

  /** Erases the account after checking its current password. */
  eraseAccount(identity: AuthIdentity, password: string): Promise<void>;

  /** The account's data as a readable JSON file, for the account itself only. */
  exportAccount(identity: AuthIdentity): Promise<string>;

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

  /**
   * Re-resolves the identity against a different unit of the building it is
   * already in. Must reject a unit the account does not hold there — same
   * reason as the two above.
   */
  setActiveUnit(identity: AuthIdentity, unitId: string): Promise<AuthIdentity>;

  /**
   * Re-resolves the identity against nothing in particular — same panel, same
   * building, same unit, freshly read.
   *
   * The session is a snapshot taken at sign-in, and the world moves: an
   * administrator adds somebody to a unit, or withdraws a right, while that
   * person is signed in. Reloading the page does not help, because the page is
   * rendered from the cookie. This is what makes it help.
   *
   * Keeps the current scope where it still exists and falls back where it does
   * not — `selectScope` already does exactly that, and a right withdrawn
   * mid-session must move the viewer rather than leave them somewhere they can
   * no longer be.
   */
  refreshAccess(identity: AuthIdentity): Promise<AuthIdentity>;
};

/**
 * The credential for a Core call, if there is one. With none the call still goes
 * out, as `upstreamAuth`'s do: Core answers 401 when it is up, and `proxyJson`
 * reports no connection when it is not. Refusing here would tell someone whose
 * backend is down that their session had expired.
 */
async function accessToken(): Promise<string | undefined> {
  // A page render cannot write the cookie a refresh needs (`withRenderCredential`).
  const rendering = currentRenderCredential();
  if (rendering !== undefined) return rendering.accessToken;
  return (await getUpstreamCredential())?.accessToken;
}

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

  async claimInvite(identity, token) {
    return claimInvite(identity, token);
  },

  async createOrganizationRequest(identity, body) {
    return createOrganizationRequest(identity, body);
  },

  async listOrganizationRequests(identity) {
    return listOwnOrganizationRequests(identity);
  },

  async withdrawOrganizationRequest(identity, requestId) {
    withdrawOrganizationRequest(identity, requestId);
  },

  async eraseAccount(identity, password) {
    eraseAccount(identity, password);
  },

  async exportAccount(identity) {
    return `${JSON.stringify(exportAccount(identity), null, 2)}\n`;
  },

  async setActiveOrganization(identity, orgId) {
    return switchOrganization(identity, orgId);
  },

  async setPanel(identity, panel) {
    return switchPanel(identity, panel);
  },

  async setActiveUnit(identity, unitId) {
    return switchUnit(identity, unitId);
  },

  async refreshAccess(identity) {
    return refreshAccess(identity);
  },
};

/**
 * Maps one building's access, as Core states it, into the app's own shape.
 *
 * The names differ on purpose. Core says `organizations` and `organizationId`;
 * this app has said `memberships` and `orgId` since before the endpoint
 * existed, and `src/lib/api/types.ts` is a hand-written model rather than a
 * mirror of the wire. Translating in one function keeps a rename out of a
 * change that is already about behaviour.
 *
 * Nothing is dropped, reordered or deduplicated. Every unit arrives because
 * every unit is a separate tenure with its own ballot, and the ordering is
 * already deterministic upstream — sorting again here would only introduce a
 * second opinion about it.
 */
function toMembership(organization: CoreOrganizationAccess): OrgMembership {
  return {
    orgId: organization.organizationId,
    orgName: organization.organizationName,
    orgAddress: organization.organizationAddress,
    isAdmin: organization.isAdmin,
    units: organization.memberships.map((membership) => ({
      membershipId: membership.membershipId,
      unitId: membership.unitId,
      unit: membership.unit,
      unitRole: membership.unitRole,
    })),
  };
}

/**
 * Reads the caller's access again, from Core, with the session's own
 * credential.
 *
 * Both switches go through here rather than reusing what the cookie already
 * holds. Rights are granted per building and can be withdrawn between two
 * clicks; a switch that trusted the previous cookie would let a demoted
 * administrator keep the admin panel for as long as they avoided signing out.
 * The cost is one round trip on a control used a few times a day.
 */
async function readAccount() {
  const credential = await getUpstreamCredential();
  if (!credential) {
    throw new ApiError(401, "Your session has expired. Sign in again.");
  }

  return coreMe(credential.accessToken);
}

async function readAccess(): Promise<OrgMembership[]> {
  return (await readAccount()).organizations.map(toMembership);
}

/**
 * Backed by the Core backend, and by nothing else.
 *
 * The identity is exactly what Core will vouch for: `GET /auth/me` answers with
 * the account and every building it may act in, so a session assembled here
 * reaches the app the same way a demo one does. An account that belongs to
 * nothing still arrives with no memberships — that is not a failure but a new
 * account, and `src/proxy.ts` sends it to `routes.welcome`.
 *
 * An earlier version filled the gap from the demo store, matched by email;
 * since `POST /auth/register` on Core is public and unverified, registering a
 * seeded demo address was enough to be handed that account's administrator
 * rights. Guessing an email is not authorisation, so the mechanism is gone.
 * Memberships come from Core or they do not come at all.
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

    const memberships = user.organizations.map(toMembership);

    // `selectScope` decides the panel and the building, and it is the same
    // function the demo store calls. With nothing to scope to it answers
    // "resident" and null, which grants nothing — every capability is resolved
    // against a membership, and there are none.
    const identity: AuthIdentity = {
      userId: user.id,
      name: user.name,
      email: user.email,
      memberships,
      ...selectScope(memberships),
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

  async createOrganizationRequest(_identity, body) {
    return coreCreateOrganizationRequest(await accessToken(), body);
  },

  async listOrganizationRequests() {
    try {
      return await coreListOwnOrganizationRequests(await accessToken());
    } catch (error) {
      // 501 is `proxyJson` reporting a route Core does not serve. The list is
      // then unknown, which is not a failure of the welcome page: the form still
      // works, and Core's own 409 stops a request it cannot accept.
      if (error instanceof ApiError && error.status === 501) return null;
      throw error;
    }
  },

  async withdrawOrganizationRequest(_identity, requestId) {
    await coreWithdrawOrganizationRequest(await accessToken(), requestId);
  },

  async eraseAccount(_identity, password) {
    await coreEraseAccount(await accessToken(), password);
  },

  async exportAccount() {
    return coreExportAccount(await accessToken());
  },

  async claimInvite(identity, token) {
    const credential = await getUpstreamCredential();
    if (!credential) {
      throw new ApiError(401, "Your session has expired. Sign in again.");
    }

    await coreClaimInvite(credential.accessToken, token);

    // Re-read rather than patch: the claim may have produced the account's
    // first building, and with it a panel it could not stand in a moment ago.
    const memberships = await readAccess();
    return {
      ...identity,
      memberships,
      ...selectScope(memberships, {
        panel: identity.panel,
        activeOrgId: identity.activeOrgId ?? undefined,
        activeUnitId: identity.activeUnitId,
      }),
    };
  },

  async setActiveOrganization(identity, orgId) {
    const memberships = await readAccess();

    if (memberships.length === 0) {
      throw new ApiError(403, "This account does not belong to any building yet.");
    }

    // `selectScope` treats the building as a preference and falls back to the
    // first one in the panel when it cannot be honoured. Here it is not a
    // preference: the switcher is a client control, and answering a request for
    // one building with the contents of another would be worse than refusing.
    // Comparing against what it returned is how that fallback is detected —
    // including the case of a building the account belongs to but which means
    // nothing in the panel it is standing in.
    const scope = selectScope(memberships, {
      panel: identity.panel,
      activeOrgId: orgId,
    });
    if (scope.activeOrgId !== orgId) {
      throw new ApiError(403, "That building is not available in this panel.");
    }

    return { ...identity, memberships, ...scope };
  },

  async setPanel(identity, panel) {
    const memberships = await readAccess();

    if (!canUsePanel(memberships, panel)) {
      throw new ApiError(
        403,
        panel === "admin"
          ? "You do not administer any building."
          : "You are not assigned to a unit in any building.",
      );
    }

    // The current building is carried across when it exists on both sides —
    // switching hats in the same building is the common case, and losing your
    // place while doing it is jarring. `selectScope` drops it when it does not.
    return {
      ...identity,
      memberships,
      ...selectScope(memberships, {
        panel,
        activeOrgId: identity.activeOrgId ?? undefined,
        activeUnitId: identity.activeUnitId,
      }),
    };
  },

  async refreshAccess(identity) {
    const user = await readAccount();
    const memberships = user.organizations.map(toMembership);

    return {
      ...identity,
      name: user.name,
      memberships,
      ...selectScope(memberships, {
        panel: identity.panel,
        activeOrgId: identity.activeOrgId ?? undefined,
        activeUnitId: identity.activeUnitId,
      }),
    };
  },

  async setActiveUnit(identity, unitId) {
    const memberships = await readAccess();

    // Same rule as the building: a preference upstream, a demand here. The
    // switcher named a unit, and quietly standing in a different one would be
    // worse than refusing — this is the scope every per-unit screen reads.
    const scope = selectScope(memberships, {
      panel: identity.panel,
      activeOrgId: identity.activeOrgId ?? undefined,
      activeUnitId: unitId,
    });
    if (scope.activeUnitId !== unitId) {
      throw new ApiError(403, "That unit is not one you hold here.");
    }

    return { ...identity, memberships, ...scope };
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
