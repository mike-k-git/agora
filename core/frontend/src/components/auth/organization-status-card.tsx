"use client";

import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { fill } from "@/lib/i18n";
import type { OrganizationStatusView } from "@/lib/schemas/organization-request";
import { useT } from "@/lib/i18n/provider";

/**
 * The one screen for a building that cannot be used right now, whatever the
 * reason: not approved yet, rejected, or on its way out. It reads the lifecycle
 * and nothing else, so it does not care where the view came from.
 */
export function OrganizationStatusCard({
  organization,
  action,
}: {
  organization: OrganizationStatusView;
  action?: ReactNode;
}) {
  const t = useT();
  const { lifecycle } = organization;

  const badge =
    lifecycle.kind === "awaiting_approval"
      ? t.auth.requestOrgAwaitingBadge
      : lifecycle.kind === "rejected"
        ? t.auth.requestOrgRejectedBadge
        : t.auth.requestOrgDeletionBadge;

  const body =
    lifecycle.kind === "awaiting_approval"
      ? t.auth.requestOrgAwaitingBody
      : lifecycle.kind === "rejected"
        ? t.auth.requestOrgRejectedBody
        : fill(t.auth.requestOrgDeletionBody, { date: formatDate(lifecycle.effectiveAt, t) });

  return (
    <Card className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-heading text-sm font-semibold">{organization.name}</h3>
        <Badge variant={lifecycle.kind === "awaiting_approval" ? "secondary" : "outline"}>
          {badge}
        </Badge>
      </div>
      {organization.address ? (
        <p className="text-xs text-muted-foreground">{organization.address}</p>
      ) : null}
      <p className="text-sm text-muted-foreground text-pretty">{body}</p>
      {lifecycle.kind === "rejected" && lifecycle.reason ? (
        <p className="text-sm text-pretty">
          {fill(t.auth.requestOrgRejectedReason, { reason: lifecycle.reason })}
        </p>
      ) : null}
      {organization.submittedAt ? (
        <p className="text-xs text-muted-foreground">
          {fill(t.auth.requestOrgSubmitted, { date: formatDate(organization.submittedAt, t) })}
        </p>
      ) : null}
      {action}
    </Card>
  );
}
