import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/app-shell";
import { Providers } from "@/components/layout/providers";
import { getSession } from "@/lib/auth/session";
import { routes } from "@/lib/routes";

/**
 * Server component on purpose: the session is read from the cookie here and
 * handed to the client tree, so no page ever renders without an identity and
 * no extra round trip is needed to find out who the viewer is.
 *
 * The proxy already redirects unauthenticated requests; the guard below is the
 * belt-and-braces case where the cookie expires between the two.
 */
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session) redirect(routes.login);

  return (
    <Providers session={session}>
      <AppShell>{children}</AppShell>
    </Providers>
  );
}
