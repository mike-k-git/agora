"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { MotionCard } from "@/components/motion-card";
import { NotificationItem } from "@/components/notification-item";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { ProposalCard } from "@/components/proposal-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { api, queryKeys } from "@/lib/api/client";
import type { DashboardSummary } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill, t } from "@/lib/i18n";

function IdentityCard({ identity }: { identity: DashboardSummary["identity"] }) {
  const role =
    identity.unitRole === "OWNER"
      ? fill(t.dashboard.identityOwner, { unit: identity.unit ?? "" })
      : identity.unitRole === "TENANT"
        ? fill(t.dashboard.identityTenant, { unit: identity.unit ?? "" })
        : t.dashboard.identityNoUnit;

  return (
    <div className="rounded-xl border border-border bg-card p-5">
      <p className="text-sm text-muted-foreground">{t.dashboard.greeting}</p>
      <p className="mt-1 font-heading text-xl font-semibold">{identity.name}</p>
      <p className="mt-2 text-sm text-muted-foreground">
        {role} · {identity.orgName}
        {identity.isAdmin ? ` · ${t.dashboard.identityAdmin}` : ""}
      </p>
    </div>
  );
}

export default function DashboardPage() {
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.getDashboard,
  });

  return (
    <PageContainer>
      <PageHeader title={t.dashboard.title} />

      {isPending ? <LoadingState className="mt-6" rows={4} /> : null}

      {isError ? (
        <ErrorState className="mt-6" message={error.message} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <div className="mt-6 flex flex-col gap-8">
          <IdentityCard identity={data.identity} />

          <Section
            title={t.dashboard.activeMotions}
            action={
              <Button variant="link" size="sm" render={<Link href={routes.motions} />}>
                {t.common.viewAll}
              </Button>
            }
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
            action={
              <Button variant="link" size="sm" render={<Link href={routes.proposals} />}>
                {t.common.viewAll}
              </Button>
            }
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
            action={
              <Button
                variant="link"
                size="sm"
                render={<Link href={routes.notifications} />}
              >
                {t.common.viewAll}
              </Button>
            }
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
      ) : null}
    </PageContainer>
  );
}
