import type { Metadata } from "next";
import Link from "next/link";
import { Info } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

export const metadata: Metadata = { title: t.auth.registerTitle };

/**
 * Account creation is a backend concern and is not wired in this preview, so
 * the page says so plainly instead of showing a form that cannot succeed.
 */
export default function RegisterPage() {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-6 px-4 py-12">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t.auth.registerTitle}
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground text-pretty">
          {t.auth.registerSubtitle}
        </p>
      </div>

      <Card className="flex gap-3">
        <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="text-sm text-muted-foreground text-pretty">
          {t.settings.backendPending}
        </p>
      </Card>

      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t.auth.haveAccount}</span>
        <Button variant="link" size="sm" render={<Link href={routes.login} />}>
          {t.auth.loginLink}
        </Button>
      </div>
    </div>
  );
}
