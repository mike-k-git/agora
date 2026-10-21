import "server-only";

import {
  activeMembership,
  panelMemberships,
  type AuthIdentity,
  type OrgMembership,
  type Panel,
} from "@/lib/api/types";
import {
  can,
  denialMessage,
  roleOf,
  type Capability,
  type Role,
} from "@/lib/auth/permissions";
import { ApiError } from "@/lib/mock/store";

/**
 * The identity as server-side selectors want it: account fields plus the
 * active membership flattened onto one object, so a selector can ask for
 * `viewer.orgId` or `viewer.isAdmin` without resolving the membership itself.
 *
 * This is deliberately *not* the wire shape. `AuthIdentity` keeps one copy of
 * every per-building fact; `Viewer` is a derived convenience that exists only
 * for the duration of one request and is never serialised.
 *
 * `isAdmin` here is administrator rights **in the active building only**.
 * Rights are held per membership, so an account that administers one building
 * is an ordinary resident everywhere else. `role` folds that together with the
 * panel and is what capability checks read.
 */
export type Viewer = {
  userId: string;
  /** Null until Core serves a name; screens fall back to the email. */
  name: string | null;
  email: string;
  panel: Panel;
  role: Role;
} & OrgMembership;

/**
 * The viewer of an aggregate request — the dashboard and notifications, which
 * read across every building in the panel.
 *
 * Kept a separate type rather than making `Viewer.orgId` nullable: the twenty
 * or so single-building selectors would each have to start proving they have a
 * building, and the compiler would stop being able to tell the two situations
 * apart.
 */
export type ScopedViewer = {
  userId: string;
  /** Null until Core serves a name; screens fall back to the email. */
  name: string | null;
  email: string;
  panel: Panel;
  role: Role;
  /** Buildings this request may read. Never empty. */
  memberships: OrgMembership[];
};

/**
 * Flattens a session scoped to one building.
 *
 * Refuses the aggregate scope: a selector that filters by `viewer.orgId` would
 * otherwise silently receive the sentinel string and return nothing, which
 * reads as "this building is empty" rather than "pick a building".
 */
export function toViewer(identity: AuthIdentity): Viewer {
  const active = activeMembership(identity);
  if (!active) {
    throw new ApiError(409, "Select a building before opening this page.");
  }

  return {
    userId: identity.userId,
    name: identity.name,
    email: identity.email,
    panel: identity.panel,
    role: roleOf(identity.panel, active),
    ...active,
  };
}

/**
 * The building a request named, checked for the right it needs there.
 *
 * Creating something is the one case where the browser has to name a building:
 * a list can span all of them and a record carries its own, but a unit that
 * does not exist yet has to be told which building it belongs to. Naming it is
 * a request, not an authorisation — the id is looked up among the viewer's own
 * memberships and the capability is resolved against that membership, so a
 * building the account does not hold is `404` rather than an act performed
 * somewhere it should not reach.
 *
 * `404` and not `403` for an unknown building, per `docs/BACKEND-CONTRACT.md`
 * §3.3: the caller has no business learning that the id exists.
 */
export function membershipFor(
  scoped: ScopedViewer,
  orgId: string,
  capability: Capability,
): OrgMembership {
  const membership = scoped.memberships.find((m) => m.orgId === orgId);
  if (!membership) {
    throw new ApiError(404, "That building is not available in this panel.");
  }

  if (!can(roleOf(scoped.panel, membership), capability)) {
    throw new ApiError(403, denialMessage(capability));
  }

  return membership;
}

/**
 * Resolves the buildings an aggregate request may read: the active one alone,
 * or every building in the panel.
 */
export function toScopedViewer(identity: AuthIdentity): ScopedViewer {
  const active = activeMembership(identity);
  const memberships = active
    ? [active]
    : panelMemberships(identity.memberships, identity.panel);

  return {
    userId: identity.userId,
    name: identity.name,
    email: identity.email,
    panel: identity.panel,
    role: roleOf(identity.panel, active),
    memberships,
  };
}

