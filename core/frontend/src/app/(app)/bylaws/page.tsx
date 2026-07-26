"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { ClauseStatusBadge } from "@/components/badges";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api, queryKeys } from "@/lib/api/client";
import type { ClauseSummary } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

function ClauseRow({ clause }: { clause: ClauseSummary }) {
  const repealed = clause.status === "repealed";

  return (
    <Link
      href={routes.bylawClause(clause.id)}
      className={cn(
        "group block rounded-xl border border-border bg-card p-4 transition-colors sm:p-5",
        "hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        repealed && "bg-card/50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-semibold text-primary">
          {clause.clauseNumber}
        </span>
        <h2
          className={cn(
            "font-heading text-base font-semibold group-hover:text-primary",
            repealed && "text-muted-foreground line-through decoration-1",
          )}
        >
          {clause.title}
        </h2>
        <ClauseStatusBadge status={clause.status} className="ml-auto" />
      </div>

      <p
        className={cn(
          "mt-2.5 font-doc text-sm leading-relaxed text-pretty",
          repealed
            ? "text-muted-foreground line-through decoration-1"
            : "text-foreground/90",
        )}
      >
        {clause.text}
      </p>

      <p className="mt-3 text-xs text-muted-foreground">
        {clause.lastAmendedAt
          ? fill(t.bylaws.lastAmended, { date: formatDate(clause.lastAmendedAt) })
          : t.bylaws.neverAmended}
      </p>
    </Link>
  );
}

export default function BylawsPage() {
  const [includeRepealed, setIncludeRepealed] = useState(false);

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.bylaws(includeRepealed),
    queryFn: () => api.getClauses(includeRepealed),
  });

  return (
    <PageContainer>
      <PageHeader
        title={t.bylaws.title}
        description={t.bylaws.subtitle}
        actions={
          <div className="flex items-center gap-2">
            <Switch
              id="show-repealed"
              checked={includeRepealed}
              onCheckedChange={setIncludeRepealed}
            />
            <Label htmlFor="show-repealed" className="text-sm font-normal">
              {t.bylaws.showRepealed}
            </Label>
          </div>
        }
      />

      <div className="mt-6">
        {isPending ? <LoadingState rows={4} /> : null}
        {isError ? <ErrorState message={error.message} onRetry={() => refetch()} /> : null}
        {data?.length === 0 ? <EmptyState message={t.bylaws.empty} /> : null}

        {data && data.length > 0 ? (
          <div className="flex flex-col gap-3">
            {data.map((clause) => (
              <ClauseRow key={clause.id} clause={clause} />
            ))}
          </div>
        ) : null}
      </div>
    </PageContainer>
  );
}
