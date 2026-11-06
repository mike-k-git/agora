import { Suspense } from "react";
import type { Metadata } from "next";

import { ClaimInviteForm } from "@/components/auth/claim-invite-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

import { SiteFooter } from "@/components/layout/site-footer";
import { getT } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t.auth.welcomeInvitedTitle };
}

export default async function JoinPage() {
  const t = await getT();
  return (
    // `flex-1` rather than `min-h-full`: the body has only a minimum height, so a
    // percentage of it resolves to nothing and the footer sat under the card.
    <div className="flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-lg flex-none flex-col justify-center gap-6 px-4 py-12 sm:flex-1">
        <Card className="flex flex-col gap-3">
          <h1 className="font-heading text-2xl font-semibold">
            {t.auth.welcomeInvitedTitle}
          </h1>
          <p className="text-sm text-muted-foreground text-pretty">
            {t.auth.welcomeInvitedBody}
          </p>
          <Suspense fallback={<Skeleton className="h-24 w-full rounded-lg" />}>
            <ClaimInviteForm />
          </Suspense>
        </Card>
        <SignOutButton />
      </div>
      <SiteFooter className="mt-auto" />
    </div>
  );
}