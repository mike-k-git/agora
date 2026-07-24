"use client";
import { createContext, useContext, useState, ReactNode } from "react";
import type { AuthIdentity } from "@/lib/api/types";

type Session = AuthIdentity | null;

export type AuthContextValue = {
    session: Session;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }){
    const [session] = useState<Session>(null);

    return (
        <AuthContext.Provider value={{ session }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error("useAuth must be used within an AuthProvider");
    }
    return context;
}