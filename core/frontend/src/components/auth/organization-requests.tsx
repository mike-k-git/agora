"use client";

import { useCallback, useEffect, useState } from "react";

import { OrganizationStatusCard } from "@/components/auth/organization-status-card";
import { RequestOrganizationForm } from "@/components/auth/request-organization-form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormError } from "@/components/ui/form-field";
import { Skeleton } from "@/components/ui/skeleton";
import {
  listOrganizationRequests,
  withdrawOrganizationRequest,
} from "@/lib/auth/client-actions";
import type {
  OrganizationRequestsView,
  OrganizationStatusView,
} from "@/lib/schemas/organization-request";
import { useT } from "@/lib/i18n/provider";

/**
 * The account's own building requests, and the form for another one.
 *
 * The list comes through a Server Action because this page has no query client
 * and an expired access token has to be able to renew its cookie, which a
 * server component cannot do while rendering.
 *
 * While Core has no read route the list is unknown (`readable: false`). What was
 * sent from this page is kept in `sent`, so it is shown until a reload, and the
 * form then stands in for the list and Core's 409 refuses a second request.
 *
 * Withdrawing is always offered and always sends its request, so it works the
 * moment Core serves the route. Until then the answer is shown as it came.
 *
 * `initialView` is the list as the server read it for the first HTML. With it
 * the section renders at once and the browser does not ask again; without it
 * (the server could not read it) the section loads here, as before.
 */
export function OrganizationRequests({
  initialView = null,
}: {
  initialView?: OrganizationRequestsView | null;
}) {
  const t = useT();
  const [view, setView] = useState<OrganizationRequestsView | null>(initialView);
  const [sent, setSent] = useState<OrganizationStatusView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const result = await listOrganizationRequests();
    if (result.ok) {
      setView(result.view);
      setLoadError(null);
    } else {
      setLoadError(result.message);
    }
  }, []);

  useEffect(() => {
    if (initialView !== null) return;
    let cancelled = false;
    void listOrganizationRequests().then((result) => {
      if (cancelled) return;
      if (result.ok) setView(result.view);
      else setLoadError(result.message);
    });
    return () => {
      cancelled = true;
    };
  }, [initialView]);

  async function withdraw(requestId: string) {
    setActionError(null);
    setWithdrawing(requestId);
    const result = await withdrawOrganizationRequest(requestId);
    if (result.ok) setSent((current) => current.filter((item) => item.id !== requestId));
    else setActionError(result.message);
    await load();
    setWithdrawing(null);
  }

  function onSettled(created: OrganizationStatusView | null) {
    if (created) setSent((current) => [created, ...current]);
    void load();
  }

  const items = view?.readable ? view.items : sent;
  const canRequest = view?.readable ? view.canRequestMore : sent.length === 0;

  return (
    <div className="flex flex-col gap-3">
      {items.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-heading text-sm font-semibold">
            {t.auth.requestOrgStatusesTitle}
          </h2>
          {items.map((organization) => (
            <OrganizationStatusCard
              key={organization.id}
              organization={organization}
              action={
                organization.lifecycle.kind === "awaiting_approval" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={withdrawing === organization.id}
                    disabled={withdrawing !== null}
                    onClick={() => void withdraw(organization.id)}
                  >
                    {withdrawing === organization.id
                      ? t.auth.requestOrgWithdrawing
                      : t.auth.requestOrgWithdraw}
                  </Button>
                ) : undefined
              }
            />
          ))}
          {actionError ? <FormError>{actionError}</FormError> : null}
        </section>
      ) : null}

      {loadError ? (
        <Card variant="subtle" className="flex flex-col items-start gap-2">
          <FormError>{loadError}</FormError>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            {t.common.retry}
          </Button>
        </Card>
      ) : view === null ? (
        <Skeleton className="h-40 w-full rounded-lg" />
      ) : canRequest ? (
        <Card variant="subtle" className="flex flex-col items-start gap-3">
          <div className="flex flex-col gap-1.5">
            <h2 className="font-heading text-sm font-semibold">
              {t.auth.welcomeOwnOrgTitle}
            </h2>
            <p className="text-sm text-muted-foreground text-pretty">
              {t.auth.welcomeOwnOrgBody}
            </p>
          </div>
          <RequestOrganizationForm onSettled={onSettled} />
        </Card>
      ) : null}
    </div>
  );
}
