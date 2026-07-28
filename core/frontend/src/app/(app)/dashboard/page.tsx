"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";

import { MotionCard } from "@/components/motion-card";
import { MotionAdminRow } from "@/components/motions/motion-admin-row";
import { NotificationItem } from "@/components/notification-item";
import { OrgBadge } from "@/components/org-badge";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { ProposalCard } from "@/components/proposal-card";
import { RelativeTime } from "@/components/relative-time";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { AdminDashboard, MotionSummary, ResidentDashboard } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { t } from "@/lib/i18n";

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-heading text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function ViewAll({ href }: { href: string }) {
  return (
    <Button variant="link" size="sm" render={<Link href={href} />}>
      {t.common.viewAll}
    </Button>
  );
}

/* ------------------------------------------------------------------ */
/* Resident                                                            */
/* ------------------------------------------------------------------ */

function ResidentView({ data }: { data: ResidentDashboard }) {
  return (
    <div className="mt-8 flex flex-col gap-8">
      <Section
        title={t.dashboard.activeMotions}
        action={<ViewAll href={routes.motions} />}
      >
        {data.activeMotions.length === 0 ? (
          <EmptyState message={t.dashboard.activeMotionsEmpty} />
        ) : (
          <div className="flex flex-col gap-3">
            {data.activeMotions.map((motion) => (
              <MotionCard key={motion.id} motion={motion} />
            ))}
          </div>
        )}
      </Section>

      <Section
        title={t.dashboard.topProposals}
        action={<ViewAll href={routes.proposals} />}
      >
        {data.topProposals.length === 0 ? (
          <EmptyState message={t.dashboard.topProposalsEmpty} />
        ) : (
          <div className="flex flex-col gap-3">
            {data.topProposals.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} />
            ))}
          </div>
        )}
      </Section>

      <Section
        title={t.dashboard.recentNotifications}
        action={<ViewAll href={routes.notifications} />}
      >
        {data.recentNotifications.length === 0 ? (
          <EmptyState message={t.dashboard.recentNotificationsEmpty} />
        ) : (
          <div className="flex flex-col gap-3">
            {data.recentNotifications.map((notification) => (
              <NotificationItem key={notification.id} notification={notification} />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Administration                                                      */
/* ------------------------------------------------------------------ */

/**
 * The two states that are actually waiting on a person. Everything else on this
 * screen is information; this is a queue.
 */
function NeedsAttention({
  title,
  body,
  motions,
}: {
  title: string;
  body: string;
  motions: MotionSummary[];
}) {
  if (motions.length === 0) return null;

  return (
    <div
      role="alert"
      className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 sm:p-5"
    >
      <p className="flex items-center gap-2 font-medium text-destructive">
        <AlertTriangle className="size-4" aria-hidden />
        {title}
      </p>
      <p className="mt-1.5 text-sm text-muted-foreground text-pretty">{body}</p>
      <ul className="mt-3 flex flex-col gap-2">
        {motions.map((motion) => (
          <li key={motion.id} className="flex flex-wrap items-center gap-2">
            <OrgBadge org={motion.org} />
            <span className="min-w-0 flex-1 truncate text-sm">{motion.title}</span>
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
  );
}

function AdminView({ data }: { data: AdminDashboard }) {
  return (
    <div className="mt-8 flex flex-col gap-8">
      <NeedsAttention
        title={t.admin.sealFailedTitle}
        body={t.admin.sealFailedBody}
        motions={data.sealFailedMotions}
      />
      <NeedsAttention
        title={t.admin.awaitingSealTitle}
        body={t.admin.awaitingSealBody}
        motions={data.awaitingSeal}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label={t.admin.inFlight} value={data.inFlightMotions.length} />
        <StatTile label={t.admin.drafts} value={data.draftMotions.length} />
        <StatTile label={t.admin.activeUnits} value={data.activeUnits} />
        <StatTile label={t.admin.openProposals} value={data.openProposals} />
      </div>

      <Section title={t.admin.inFlight} action={<ViewAll href={routes.motions} />}>
        {data.inFlightMotions.length === 0 ? (
          <EmptyState message={t.admin.inFlightEmpty} />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            {data.inFlightMotions.map((motion) => (
              <MotionAdminRow key={motion.id} motion={motion} />
            ))}
          </div>
        )}

        {/* Stated rather than merely absent: the silence about turnout is a
            rule of the product, not a gap in the screen. */}
        <p className="mt-3 flex items-start gap-2 text-xs text-muted-foreground text-pretty">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {t.admin.privacyNote}
        </p>
      </Section>

      <Section
        title={t.admin.proposalPressure}
        action={<ViewAll href={routes.proposals} />}
      >
        {data.topProposals.length === 0 ? (
          <EmptyState message={t.admin.proposalPressureEmpty} />
        ) : (
          <div className="flex flex-col gap-3">
            {data.topProposals.map((proposal) => (
              <ProposalCard key={proposal.id} proposal={proposal} />
            ))}
          </div>
        )}
      </Section>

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
                <OrgBadge org={entry.org} />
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
  );
}

/* ------------------------------------------------------------------ */

/**
 * Sections are the same whether the viewer is looking at one building or all of
 * them — grouped by what the thing *is*, not by where it came from. Each record
 * names its own building, which is what makes one list across three of them
 * readable without splitting the page into three of everything.
 */
export default function DashboardPage() {
  const { panel } = useAuth();

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.getDashboard,
  });

  return (
    <PageContainer>
      <PageHeader
        title={t.dashboard.title}
        description={
          panel === "admin" ? t.admin.subtitle : t.dashboard.subtitleResident
        }
      />

      {isPending ? <LoadingState className="mt-6" rows={4} /> : null}

      {isError ? (
        <ErrorState className="mt-6" message={error.message} onRetry={() => refetch()} />
      ) : null}

      {data?.panel === "admin" ? <AdminView data={data} /> : null}
      {data?.panel === "resident" ? <ResidentView data={data} /> : null}
    </PageContainer>
  );
}
