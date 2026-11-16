import type { Metadata } from "next";
import Link from "next/link";

import { RegisterForm } from "@/components/auth/register-form";
import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { getT } from "@/lib/i18n/server";
import { openGraph } from "@/lib/metadata";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t.auth.registerTitle, openGraph: await openGraph({ path: routes.register, title: t.auth.registerTitle }) };
}

export default async function RegisterPage() {
  const t = await getT();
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

      <RegisterForm />

      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t.auth.haveAccount}</span>
        <Button variant="link" size="sm" render={<Link href={routes.login} />}>
          {t.auth.loginLink}
        </Button>
      </div>
    </div>
  );
}
