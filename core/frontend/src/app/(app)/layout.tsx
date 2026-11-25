import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/app-shell";
import { Providers } from "@/components/layout/providers";
import { RenderedQueries } from "@/components/rendered-queries";
import { queryKeys } from "@/lib/api/client";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { readNotificationPage } from "@/lib/api/notifications";
import { prefetchForRender } from "@/lib/api/render";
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

  // The bell's count is in the header of every page, so it is read here, once,
  // the same way the pages read theirs (`src/lib/api/render.ts`).
  const shell = await prefetchForRender((viewer) => [
    { key: queryKeys.notificationBell, read: () => readNotificationPage(viewer, null) },
  ]);

  return (
    <Providers session={session} demoData={mockDataEnabled()}>
      <RenderedQueries queries={shell}>
        <AppShell>{children}</AppShell>
      </RenderedQueries>
    </Providers>
  );
}
