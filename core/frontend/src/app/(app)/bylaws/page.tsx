"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { ClauseStatusBadge } from "@/components/badges";
import { OrgBadge } from "@/components/org-badge";
import { PageContainer, PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { ClauseSummary } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/provider";

function ClauseRow({ clause }: { clause: ClauseSummary }) {
  const t = useT();
  const repealed = clause.status === "repealed";
  const pending = clause.pendingAmendment;

  return (
    <Link
      href={routes.bylawClause(clause.id)}
      className={cn(
        "group block rounded-xl border bg-card p-4 transition-colors sm:p-5",
        "hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        // A rule with a vote hanging over it is outlined, so the list itself
        // shows where the rulebook is about to move.
        pending ? "border-dashed border-primary/50 bg-accent/20" : "border-border",
        repealed && "bg-card/50",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <OrgBadge org={clause.org} />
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

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="text-xs text-muted-foreground">
          {clause.lastAmendedAt
            ? fill(t.bylaws.lastAmended, { date: formatDate(clause.lastAmendedAt, t) })
            : t.bylaws.neverAmended}
        </p>
        {pending ? (
          <>
            <Badge variant="secondary">{t.bylaws.pending.badge}</Badge>
            <span className="text-xs text-muted-foreground">
              {fill(t.bylaws.pending.takesEffect, {
                date: formatDate(pending.effectiveAt, t),
              })}
            </span>
          </>
        ) : null}
      </div>
    </Link>
  );
}

export default function BylawsPage() {
  const t = useT();
  const canPropose = useCan("bylaw:propose");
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
          <div className="flex flex-wrap items-center gap-3">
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
            {/* Even adding a rule goes to the building for a vote. */}
            {canPropose ? (
              <Button
                variant="outline"
                render={
                  <Link href={`${routes.motionsNew}?amendment=new`} />
                }
              >
                <Plus aria-hidden />
                {t.bylaws.proposeNewClause}
              </Button>
            ) : null}
          </div>
        }
      />

      <div className="mt-6">
        {isPending ? <LoadingState rows={4} /> : null}
        {isError ? <ErrorState error={error} onRetry={() => refetch()} /> : null}
        {data?.length === 0 ? <EmptyState title={t.bylaws.empty} /> : null}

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
