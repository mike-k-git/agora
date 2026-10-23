import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ClaimInviteForm } from "@/components/auth/claim-invite-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SiteFooter } from "@/components/layout/site-footer";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { hasBuilding } from "@/lib/api/types";
import { getSession } from "@/lib/auth/session";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

export const metadata: Metadata = { title: t.auth.welcomeTitle };

/**
 * Where an account that belongs to no building lands.
 *
 * Deliberately outside both route groups. `(app)` is the shell — sidebar,
 * building switcher, panel switcher — and every part of it needs a building to
 * mean anything. `(marketing)` is public. This page is neither: it needs a
 * session and has nothing to navigate.
 *
 * A server component, so the session is read once here rather than fetched by a
 * client that would have to render something in the meantime.
 *
 * `src/proxy.ts` already routes both directions. The guard below is the
 * belt-and-braces case where the cookie changes between the two.
 */
export default async function WelcomePage() {
  const session = await getSession();
  if (!session) redirect(routes.login);
  if (hasBuilding(session)) redirect(routes.dashboard);

  return (
    <>
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-6 px-4 py-12">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t.auth.welcomeTitle}
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {t.auth.welcomeSignedInAs} <span className="font-medium">{session.email}</span>
        </p>
      </div>

      <Card className="flex flex-col gap-1.5">
        <h2 className="font-heading text-sm font-semibold">
          {t.auth.welcomeWaitingTitle}
        </h2>
        <p className="text-sm text-muted-foreground text-pretty">
          {t.auth.welcomeWaitingBody}
        </p>
      </Card>

      <Card variant="subtle" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <h2 className="font-heading text-sm font-semibold">
            {t.auth.welcomeInvitedTitle}
          </h2>
          <p className="text-sm text-muted-foreground text-pretty">
            {t.auth.welcomeInvitedBody}
          </p>
        </div>

        {/* Reads `?invite=` from the link, so it needs the client boundary and
            a fallback while it resolves. */}
        <Suspense fallback={<Skeleton className="h-24 w-full rounded-lg" />}>
          <ClaimInviteForm />
        </Suspense>
      </Card>

      <Card variant="subtle" className="flex flex-col items-start gap-2">
        <h2 className="font-heading text-sm font-semibold">
          {t.auth.welcomeOwnOrgTitle}
        </h2>
        <p className="text-sm text-muted-foreground text-pretty">
          {t.auth.welcomeOwnOrgBody}
        </p>
        {/* The request flow exists on Core (`POST /organizations/requests`) and
            has no screen yet. Shown disabled rather than hidden: the route out
            of this page is the thing someone here most needs to know exists. */}
        <Button size="sm" disabled>
          {t.auth.welcomeOwnOrgAction}
        </Button>
        <span className="text-xs text-muted-foreground">
          {t.auth.welcomeOwnOrgUnavailable}
        </span>
      </Card>

      <div>
        <SignOutButton />
      </div>
    </div>
    <SiteFooter />
    </>
  );
}
