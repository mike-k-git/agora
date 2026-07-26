"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { UnitSummary } from "@/lib/api/types";
import { t } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

function UnitRow({ unit, isOwnUnit }: { unit: UnitSummary; isOwnUnit: boolean }) {
  const inactive = unit.status === "inactive";

  return (
    <Link
      href={routes.resident(unit.id)}
      className={cn(
        "group grid gap-2 rounded-xl border bg-card p-4 transition-colors sm:grid-cols-[5rem_1fr_1fr_auto] sm:items-center sm:gap-4",
        "hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        isOwnUnit ? "border-primary/40 bg-accent/30" : "border-border",
        inactive && "bg-card/50",
      )}
    >
      <div className="flex items-center gap-2">
        <span className="font-heading text-base font-semibold group-hover:text-primary">
          {unit.unitNumber}
        </span>
      </div>

      <div className="min-w-0 text-sm">
        <span className="text-xs text-muted-foreground">{t.residents.owner}: </span>
        <span className="truncate">{unit.ownerName ?? t.residents.noOwner}</span>
      </div>

      <div className="min-w-0 text-sm">
        <span className="text-xs text-muted-foreground">{t.residents.tenant}: </span>
        <span className="truncate">{unit.tenantName ?? t.residents.noTenant}</span>
      </div>

      <div className="flex items-center gap-2 justify-self-start sm:justify-self-end">
        {isOwnUnit ? (
          <Badge variant="secondary">{t.residents.yourUnit}</Badge>
        ) : null}
        {inactive ? (
          <Badge variant="outline" className="text-muted-foreground">
            {t.residents.statusInactive}
          </Badge>
        ) : null}
        <span className="text-xs tabular-nums text-muted-foreground">
          {unit.votingWeight}
        </span>
      </div>
    </Link>
  );
}

export default function ResidentsPage() {
  const { session } = useAuth();

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.residents,
    queryFn: api.getUnits,
  });

  return (
    <PageContainer>
      <PageHeader title={t.residents.title} description={t.residents.subtitle} />

      <div className="mt-6">
        {isPending ? <LoadingState rows={5} /> : null}
        {isError ? <ErrorState message={error.message} onRetry={() => refetch()} /> : null}
        {data?.length === 0 ? <EmptyState message={t.residents.empty} /> : null}

        {data && data.length > 0 ? (
          <div className="flex flex-col gap-2">
            {data.map((unit) => (
              <UnitRow
                key={unit.id}
                unit={unit}
                isOwnUnit={unit.id === session.unitId}
              />
            ))}
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}
