"use client";

import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AuthProvider } from "@/context/auth-context";
import { ApiClientError } from "@/lib/api/client";
import type { AuthIdentity } from "@/lib/api/types";

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // A 401/403/404 will not fix itself on retry; anything else might.
        retry: (failureCount, error) =>
          error instanceof ApiClientError && error.status >= 400 && error.status < 500
            ? false
            : failureCount < 2,
      },
    },
  });
}

export function Providers({
  session,
  children,
}: {
  session: AuthIdentity;
  children: ReactNode;
}) {
  // Created once per browser session — a new client on every render would
  // throw the cache away on each navigation.
  const [queryClient] = useState(createQueryClient);

  return (
      <QueryClientProvider client={queryClient}>
        <AuthProvider session={session}>{children}</AuthProvider>
      </QueryClientProvider>
  );
}
