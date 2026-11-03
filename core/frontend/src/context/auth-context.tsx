"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

import {
  activeMembership,
  panelMemberships,
  type AuthIdentity,
  type OrgMembership,
  type Panel,
} from "@/lib/api/types";
import { can, roleOf, type Capability, type Role } from "@/lib/auth/permissions";

export type AuthContextValue = {
  /** The account and every building it belongs to. */
  session: AuthIdentity;
  /** Which set of responsibilities the viewer is acting under. */
  panel: Panel;
  /**
   * The building currently in view, or null when the viewer selected every
   * building at once. Every per-building fact — the name, the viewer's unit,
   * and crucially `isAdmin` — is read from here, so a component can never
   * accidentally use rights held in a different building.
   */
  org: OrgMembership | null;
  /** The buildings selectable in this panel. Never empty. */
  scope: OrgMembership[];
  /** What the viewer may do right now. Mirrors the server's matrix. */
  role: Role;
  /**
   * Whether this deployment runs on the demo store. Read on the server, because
   * `USE_MOCK_DATA` is not available in the browser.
   */
  demoData: boolean;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/**
 * The session is resolved on the server in the `(app)` layout and handed down,
 * so no client render ever happens without an identity — the proxy guarantees
 * the layout only runs for authenticated requests.
 *
 * The active membership, the panel's building list and the role are all
 * derived once here rather than in each consumer: that keeps a single source of
 * truth in `session.memberships` while callers still get flat access.
 */
export function AuthProvider({
  session,
  demoData,
  children,
}: {
  session: AuthIdentity;
  demoData: boolean;
  children: ReactNode;
}) {
  const value = useMemo<AuthContextValue>(() => {
    const org = activeMembership(session);
    return {
      session,
      panel: session.panel,
      org,
      scope: panelMemberships(session.memberships, session.panel),
      role: roleOf(session.panel, org),
      demoData,
    };
  }, [session, demoData]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

/**
 * Whether the viewer may do something, by the same matrix the server enforces.
 *
 * Use it to decide what to *render*. It is not a security boundary — every
 * mutation is checked again in the store — but rendering a control the server
 * would refuse is its own kind of bug.
 */
export function useCan(capability: Capability): boolean {
  return can(useAuth().role, capability);
}
