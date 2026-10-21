import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { LoginForm } from "@/components/auth/login-form";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

export const metadata: Metadata = { title: t.auth.loginTitle };

export default function LoginPage() {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-6 px-4 py-12">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t.auth.loginTitle}
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground">{t.auth.loginSubtitle}</p>
      </div>

      {/* The demo credentials are offered only where they work. Against a real
          Core they name four accounts that do not exist, on a form that does
          accept passwords. */}
      <Suspense fallback={<Skeleton className="h-72 w-full rounded-xl" />}>
        <LoginForm demoAccounts={mockDataEnabled()} />
      </Suspense>

      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t.auth.noAccount}</span>
        <Button variant="link" size="sm" render={<Link href={routes.register} />}>
          {t.auth.registerLink}
        </Button>
      </div>
    </div>
  );
}
