import type { Metadata } from "next";
import Link from "next/link";

import { ClaimInviteForm } from "@/components/auth/claim-invite-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Card } from "@/components/ui/card";

import { SiteFooter } from "@/components/layout/site-footer";
import { getT } from "@/lib/i18n/server";
import { routes } from "@/lib/routes";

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
          <ClaimInviteForm />
        </Card>
        {/* Reached from the account menu as well as from a link: a way back
            without joining. An account with no building lands on the welcome
            page from there. */}
        <Link
          href={routes.dashboard}
          className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          {t.nav.backToApp}
        </Link>
        <SignOutButton />
      </div>
      <SiteFooter className="mt-auto" />
    </div>
  );
}