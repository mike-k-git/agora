"use client";

import Link from "next/link";
import { ArrowLeftRight, ShieldOff } from "lucide-react";

import { usePanelSwitch } from "@/components/sidebar/panel-switch";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError } from "@/components/ui/form-field";
import { useAuth } from "@/context/auth-context";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

/**
 * Shown when a page's whole purpose belongs to the panel the viewer is not in.
 *
 * The proxy already redirects these routes, but it only runs on a request.
 * Switching panels happens client-side, so a page that is already mounted has
 * to be able to say no on its own — otherwise the moment between the switch and
 * the refresh leaves a form on screen that the server will refuse.
 *
 * It offers the switch rather than only refusing: the viewer is almost always
 * someone who *can* do this, standing in the wrong place.
 */
export function WrongPanel() {
  const t = useT();
  const { panel } = useAuth();
  const { available, label, pending, error, switchTo } = usePanelSwitch();

  return (
    <Card className="flex flex-col items-start gap-3 p-5">
      <div className="flex items-center gap-2">
        <ShieldOff className="size-4 text-muted-foreground" aria-hidden />
        <span className="text-sm font-medium">{t.panel.wrongPanelTitle}</span>
      </div>

      <p className="text-sm text-muted-foreground text-pretty">
        {panel === "admin"
          ? t.panel.wrongPanelBodyResident
          : t.panel.wrongPanelBodyAdmin}
      </p>

      <div className="flex flex-wrap gap-2">
        {available ? (
          <Button size="sm" disabled={pending} onClick={() => switchTo()}>
            <ArrowLeftRight aria-hidden />
            {pending ? t.panel.switching : label}
          </Button>
        ) : null}
        <Button variant="outline" size="sm" render={<Link href={routes.dashboard} />}>
          {t.errors.goToDashboard}
        </Button>
      </div>

      {error ? (
        <FormError>{error}</FormError>
      ) : null}
    </Card>
  );
}
