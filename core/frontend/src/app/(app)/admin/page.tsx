"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";

import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { RelativeTime } from "@/components/relative-time";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { fill, t } from "@/lib/i18n";
import { routes } from "@/lib/routes";

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-heading text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export default function AdminPage() {
  const { session } = useAuth();

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.adminOverview,
    queryFn: api.getAdminOverview,
  });

  return (
    <PageContainer>
      <PageHeader
        title={t.admin.title}
        description={fill(t.admin.subtitle, { org: session.orgName })}
      />

      {isPending ? <LoadingState className="mt-6" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-6" message={error.message} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <div className="mt-6 flex flex-col gap-8">
          {data.sealFailedMotions.length > 0 ? (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 sm:p-5"
            >
              <p className="flex items-center gap-2 font-medium text-destructive">
                <AlertTriangle className="size-4" aria-hidden />
                {t.admin.sealFailedTitle}
              </p>
              <p className="mt-1.5 text-sm text-muted-foreground text-pretty">
                {t.admin.sealFailedBody}
              </p>
              <ul className="mt-3 flex flex-col gap-2">
                {data.sealFailedMotions.map((motion) => (
                  <li key={motion.id} className="flex flex-wrap items-center gap-3">
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {motion.title}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      render={<Link href={routes.motion(motion.id)} />}
                    >
                      {t.admin.reviewMotion}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label={t.admin.activeUnits} value={data.activeUnits} />
            <StatTile label={t.admin.inactiveUnits} value={data.inactiveUnits} />
            <StatTile label={t.admin.openMotions} value={data.openMotions} />
            <StatTile label={t.admin.openProposals} value={data.openProposals} />
          </div>

          <Section title={t.admin.actionLog}>
            {data.actionLog.length === 0 ? (
              <EmptyState message={t.admin.actionLogEmpty} />
            ) : (
              <ul className="overflow-hidden rounded-xl border border-border bg-card">
                {data.actionLog.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border px-4 py-3 last:border-b-0"
                  >
                    <span className="text-sm font-medium">{entry.actor}</span>
                    <span className="min-w-0 flex-1 text-sm text-muted-foreground text-pretty">
                      {entry.action}
                    </span>
                    <RelativeTime
                      iso={entry.createdAt}
                      className="text-xs text-muted-foreground"
                    />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      ) : null}
    </PageContainer>
  );
}
