import type { Metadata } from "next";
import Link from "next/link";
import { FileCheck2, ScrollText, Users } from "lucide-react";

import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import type { Dictionary } from "@/lib/i18n";
import { getT } from "@/lib/i18n/server";
import { openGraph } from "@/lib/metadata";

export async function generateMetadata(): Promise<Metadata> {
  return { openGraph: await openGraph({ path: routes.home }) };
}

const promises = (t: Dictionary) => [
  { icon: ScrollText, ...t.marketing.promise.one },
  { icon: FileCheck2, ...t.marketing.promise.two },
  { icon: Users, ...t.marketing.promise.three },
];

export default async function LandingPage() {
  const t = await getT();
  return (
    <div className="flex min-h-full flex-col">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-5 sm:px-6">
        <span className="flex items-center gap-2.5">
          <span className="font-heading text-base font-semibold">{t.common.appName}</span>
        </span>
        <Button variant="outline" size="sm" render={<Link href={routes.login} />}>
          {t.marketing.signIn}
        </Button>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-4 py-12 sm:px-6 sm:py-20">
        
        <h1 className="mt-4 max-w-3xl font-heading text-3xl leading-[1.1] font-semibold tracking-tight text-balance sm:text-5xl">
          {t.marketing.title}
        </h1>
        <p className="mt-5 max-w-xl text-base text-muted-foreground text-pretty sm:text-lg">
          {t.marketing.subtitle}
        </p>

        <div className="mt-8 flex flex-wrap gap-3">
          <Button size="lg" render={<Link href={routes.login} />}>
            {t.marketing.signIn}
          </Button>
          <Button size="lg" variant="outline" render={<Link href={routes.register} />}>
            {t.marketing.createAccount}
          </Button>
        </div>

        <ul className="mt-16 grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-3">
          {promises(t).map(({ icon: Icon, title, body }) => (
            <li key={title} className="bg-card p-5">
              <Icon className="size-5 text-primary" aria-hidden />
              <h2 className="mt-3 font-heading text-sm font-semibold">{title}</h2>
              <p className="mt-1.5 text-sm text-muted-foreground text-pretty">{body}</p>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
