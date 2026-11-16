import Link from "next/link";

import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { getT } from "@/lib/i18n/server";

export default async function NotFound() {
  const t = await getT();
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col items-center justify-center gap-4 px-4 py-20 text-center">
      <p className="font-mono text-xs tracking-widest text-muted-foreground uppercase">404</p>
      <h1 className="font-heading text-2xl font-semibold tracking-tight">
        {t.errors.notFound}
      </h1>
      <p className="text-sm text-muted-foreground text-pretty">{t.errors.notFoundBody}</p>
      <Button render={<Link href={routes.dashboard} />} className="mt-2">
        {t.errors.goToDashboard}
      </Button>
    </div>
  );
}
