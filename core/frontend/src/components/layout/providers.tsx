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
        //
        // 501 is the exception on the other side of that line. It is the
        // backend saying it serves no such route, which no amount of asking
        // changes — and the bell in the header asks on every page, so retrying
        // it turned one unbuilt endpoint into three upstream calls per
        // navigation.
        retry: (failureCount, error) => {
          if (!(error instanceof ApiClientError)) return failureCount < 2;
          if (error.status >= 400 && error.status < 500) return false;
          if (error.status === 501) return false;
          return failureCount < 2;
        },
      },
    },
  });
}

export function Providers({
  session,
  demoData,
  children,
}: {
  session: AuthIdentity;
  demoData: boolean;
  children: ReactNode;
}) {
  // Created once per browser session — a new client on every render would
  // throw the cache away on each navigation.
  const [queryClient] = useState(createQueryClient);

  return (
      <QueryClientProvider client={queryClient}>
        <AuthProvider session={session} demoData={demoData}>
          {children}
        </AuthProvider>
      </QueryClientProvider>
  );
}
