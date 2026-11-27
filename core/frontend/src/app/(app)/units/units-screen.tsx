"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { AddUnitDialog } from "@/components/units/add-unit-dialog";
import { OrgBadge } from "@/components/org-badge";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { WrongPanel } from "@/components/wrong-panel";
import { Badge } from "@/components/ui/badge";
import { useAuth, useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { UnitSummary } from "@/lib/api/types";
import { percentage } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

function UnitRow({
  unit,
  isOwnUnit,
  share,
}: {
  unit: UnitSummary;
  isOwnUnit: boolean;
  /** Null when no weight is recorded, which is not the same as a zero share. */
  share: number | null;
}) {
  const t = useT();
  const inactive = unit.status === "inactive";

  return (
    <Link
      href={routes.unit(unit.id)}
      className={cn(
        // Sized by the list, not the window. Narrow: number and badges on top, Owner
        // and Tenant side by side under them. Wide: one line of four columns, the
        // same in every row, so a badge in one row cannot move Owner and Tenant.
        "group grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-xl border bg-card px-3 py-2.5 transition-colors",
        "@2xl:grid-cols-[5rem_minmax(0,1fr)_minmax(0,1fr)_10rem] @2xl:px-4 @2xl:py-3",
        "hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        isOwnUnit ? "border-primary/40 bg-accent/30" : "border-border",
        inactive && "bg-card/50",
      )}
    >
      <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-2">
        <span className="font-heading text-base font-semibold group-hover:text-primary">
          {unit.unitNumber}
        </span>
        {/* Unit numbers repeat across buildings, so this badge is what makes
            the list readable at all when several are in view. */}
        <OrgBadge org={unit.org} />
      </div>

      <div className="col-start-1 row-start-2 flex min-w-0 items-baseline gap-1 text-sm @2xl:col-start-2 @2xl:row-start-1">
        <span className="shrink-0 text-xs text-muted-foreground">{t.units.owner}:</span>
        {/* A long address ends in "…" instead of pushing the row apart; the
            whole of it is on hover and on the unit's page. */}
        <span className="min-w-0 truncate" title={unit.ownerName ?? undefined}>
          {unit.ownerName ?? t.units.noOwner}
        </span>
      </div>

      <div className="col-start-2 row-start-2 flex min-w-0 items-baseline gap-1 text-sm @2xl:col-start-3 @2xl:row-start-1">
        <span className="shrink-0 text-xs text-muted-foreground">{t.units.tenant}:</span>
        {/* A long address ends in "…" instead of pushing the row apart; the
            whole of it is on hover and on the unit's page. */}
        <span className="min-w-0 truncate" title={unit.tenantName ?? undefined}>
          {unit.tenantName ?? t.units.noTenant}
        </span>
      </div>

      <div className="col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-2 @2xl:col-start-4">
        {isOwnUnit ? (
          <Badge variant="secondary">{t.units.yourUnit}</Badge>
        ) : null}
        {inactive ? (
          <Badge variant="outline" className="text-muted-foreground">
            {t.units.statusInactive}
          </Badge>
        ) : null}
        {/* A quota means little on its own; a share of the whole vote reads
            immediately, and it is what the number actually is. */}
        <span
          className="text-xs tabular-nums text-muted-foreground"
          aria-label={
            share === null
              ? t.units.weightUnknownLabel
              : fill(t.units.weightShareLabel, { value: share })
          }
        >
          {inactive || share === null
            ? t.common.notAvailable
            : fill(t.units.weightShare, { value: share })}
        </span>
      </div>
    </Link>
  );
}

export function ResidentsScreen() {
  const t = useT();
  const { org } = useAuth();
  const canView = useCan("resident:view");
  const canAddUnit = useCan("unit:create");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.units,
    queryFn: api.getUnits,
    enabled: canView,
  });

  /**
   * A share is a share **of its own building**. Summing weights across
   * buildings would make every unit look smaller the more buildings the
   * administrator covers — a number that changes with who is looking at it.
   */
  const totalByOrg = new Map<string, number>();
  for (const unit of data ?? []) {
    if (unit.status !== "active" || unit.votingWeight === null) continue;
    totalByOrg.set(unit.org.id, (totalByOrg.get(unit.org.id) ?? 0) + unit.votingWeight);
  }

  if (!canView) {
    return (
      <PageContainer>
        <PageHeader title={t.units.title} />
        <div className="mt-6">
          <WrongPanel />
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title={t.units.title}
        description={t.units.subtitle}
        actions={canAddUnit ? <AddUnitDialog /> : null}
      />

      <div className="mt-6">
        {isPending ? <LoadingState rows={5} /> : null}
        {isError ? (
          <ErrorState error={error} onRetry={() => refetch()} />
        ) : null}
        {data?.length === 0 ? <EmptyState title={t.units.empty} /> : null}

        {data && data.length > 0 ? (
          <div className="@container flex flex-col gap-2">
            {data.map((unit) => (
              <UnitRow
                key={unit.id}
                unit={unit}
                // Any unit the viewer holds here, not one nominated as theirs:
                // an owner of two flats recognises both rows as their own.
                isOwnUnit={Boolean(org?.units.some((u) => u.unitId === unit.id))}
                share={
                  unit.votingWeight === null
                    ? null
                    : percentage(unit.votingWeight, totalByOrg.get(unit.org.id) ?? 0)
                }
              />
            ))}
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}
