"use client";

import { createContext, useContext, type ReactNode } from "react";

import type { AuthIdentity } from "@/lib/api/types";

export type AuthContextValue = {
  session: AuthIdentity;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/**
 * The session is resolved on the server in the `(app)` layout and handed down,
 * so no client render ever happens without an identity — the proxy guarantees
 * the layout only runs for authenticated requests.
 */
export function AuthProvider({
  session,
  children,
}: {
  session: AuthIdentity;
  children: ReactNode;
}) {
  return <AuthContext.Provider value={{ session }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
