import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/app-shell";
import { Providers } from "@/components/layout/providers";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { hasBuilding } from "@/lib/api/types";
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
  // The shell itself needs a building: the switcher, the panel switcher and
  // every navigation item are per building. Rendering it for an account that
  // belongs to none would produce an app-shaped page with nothing in it.
  if (!hasBuilding(session)) redirect(routes.welcome);

  return (
    <Providers session={session} demoData={mockDataEnabled()}>
      <AppShell>{children}</AppShell>
    </Providers>
  );
}
