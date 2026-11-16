"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";

import { MotionCard } from "@/components/motions/motion-card";
import { MotionAdminRow } from "@/components/motions/motion-admin-row";
import { NotificationItem } from "@/components/notifications/notification-item";
import { OrgBadge } from "@/components/org-badge";
import { PageContainer, PageHeader, Section } from "@/components/page-header";
import { ProposalCard } from "@/components/proposals/proposal-card";
import { RelativeTime } from "@/components/relative-time";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { AdminDashboard, MotionSummary, ResidentDashboard } from "@/lib/api/types";
import { buildingLabel } from "@/lib/format";
import { routes } from "@/lib/routes";
import { fill } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-heading text-2xl font-semibold tabular-nums">{value}</p>
    </Card>
  );
}

function ViewAll({ href }: { href: string }) {
  const t = useT();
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
  const t = useT();
  return (
    <div className="mt-8 flex flex-col gap-8">
      <Section
        title={t.dashboard.activeMotions}
        action={<ViewAll href={routes.motions} />}
      >
        {data.activeMotions.length === 0 ? (
          <EmptyState title={t.dashboard.activeMotionsEmpty} />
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
          <EmptyState title={t.dashboard.topProposalsEmpty} />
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
          <EmptyState title={t.dashboard.recentNotificationsEmpty} />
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
  const t = useT();
  if (motions.length === 0) return null;

  return (
    <Card role="alert" variant="destructive" padding="lg">
      <p className="flex items-center gap-2 font-medium text-destructive">
        <AlertTriangle className="size-4" aria-hidden />
        {title}
      </p>
      <p className="mt-1.5 text-sm text-muted-foreground text-pretty">{body}</p>
      <ul className="mt-3 flex flex-col gap-2">
        {motions.map((motion) => (
          <li key={motion.id} className="flex flex-wrap items-center gap-2">
            <OrgBadge org={motion.org} />
            <span className="min-w-48 flex-1 truncate text-sm">{motion.title}</span>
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
    </Card>
  );
}

function AdminView({ data }: { data: AdminDashboard }) {
  const t = useT();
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
          <EmptyState title={t.admin.inFlightEmpty} />
        ) : (
          <Card padding="none">
            {data.inFlightMotions.map((motion) => (
              <MotionAdminRow key={motion.id} motion={motion} />
            ))}
          </Card>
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
          <EmptyState title={t.admin.proposalPressureEmpty} />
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
          <EmptyState title={t.admin.actionLogEmpty} />
        ) : (
          <Card render={<ul />} padding="none">
            {data.actionLog.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border px-4 py-3 last:border-b-0"
              >
                <OrgBadge org={entry.org} />
                <span className="text-sm font-medium">{entry.actor}</span>
                <span className="min-w-40 flex-1 text-sm wrap-anywhere text-muted-foreground text-pretty">
                  {entry.action}
                </span>
                <RelativeTime
                  iso={entry.createdAt}
                  className="text-xs text-muted-foreground"
                />
              </li>
            ))}
          </Card>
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
/**
 * Where the viewer is standing, in one line.
 *
 * A summary and not a list: choosing the unit belongs to the sidebar, which is
 * where scope is chosen for the building and the panel too. Repeating every
 * tenure here would answer a question the switcher already answers, and would
 * make this page about the account rather than about the unit it is scoped to.
 *
 * Rendered outside the dashboard query on purpose. Everything else on this page
 * comes from governance endpoints Core has not built, so when that read fails
 * there is nothing left on screen — and "where am I?" is the one question this
 * page should always answer. `GET /auth/me` answered it at sign-in; nothing
 * here needs a request.
 */
function ActiveUnit() {
  const t = useT();
  const { session, panel, org } = useAuth();

  // In the admin panel the building on screen is administered, not lived in.
  if (panel !== "resident" || !org) return null;

  const held =
    org.units.find((unit) => unit.unitId === session.activeUnitId) ?? org.units[0];
  if (!held) return null;

  return (
    <Card className="mt-6">
      <p className="text-xs text-muted-foreground">{buildingLabel(org, t)}</p>
      <p className="mt-1 font-heading text-lg font-semibold">
        {fill(t.dashboard.myUnitLine, {
          unit: held.unit ?? t.common.notAvailable,
          role:
            held.unitRole === "OWNER"
              ? t.units.ownerInline
              : t.units.tenantInline,
        })}
      </p>
      {org.units.length > 1 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {fill(t.dashboard.myUnitMore, { count: org.units.length - 1 })}
        </p>
      ) : null}
    </Card>
  );
}

/**
 * What the administered buildings look like, counted.
 *
 * Its own query, not part of the dashboard read. That one is governance-shaped
 * and Core answers `501` for all of it; this is assembled from endpoints that
 * exist, so it renders while the rest of the page is still unbuilt. Two
 * lifetimes, two queries — folding them together would mean the half that works
 * disappears whenever the half that does not fails.
 */
function Estate() {
  const t = useT();
  const { panel } = useAuth();
  const { data } = useQuery({
    queryKey: queryKeys.estate,
    queryFn: api.getEstate,
    enabled: panel === "admin",
  });

  if (panel !== "admin" || !data || data.length === 0) return null;

  return (
    <Section className="mt-8" title={t.dashboard.estateTitle}>
      <div className="flex flex-col gap-4">
        {data.map((building) => (
          <Card key={building.org.id} padding="lg">
            <div className="min-w-0">
              <p className="font-heading text-base font-semibold">{building.org.name}</p>
              {building.address ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{building.address}</p>
              ) : null}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <StatTile label={t.dashboard.estateUnits} value={building.units} />
              <StatTile label={t.dashboard.estateOccupied} value={building.occupiedUnits} />
              <StatTile label={t.dashboard.estateVacant} value={building.vacantUnits} />
              <StatTile label={t.dashboard.estateResidents} value={building.residents} />
              <StatTile label={t.dashboard.estateOwners} value={building.owners} />
              <StatTile label={t.dashboard.estateTenants} value={building.tenants} />
            </div>

            {/* Said once, under the tiles, because the two counts overlap and a
                reader who adds them up gets a number that means nothing. */}
            <p className="mt-3 text-xs text-muted-foreground">
              {t.dashboard.estatePeopleNote}
            </p>

            {building.pendingInvites > 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                {fill(t.dashboard.estateInvites, { count: building.pendingInvites })}
              </p>
            ) : null}
          </Card>
        ))}
      </div>
    </Section>
  );
}

/**
 * What a resident holds, read from the session, so it works against Core today.
 * An administrator's equivalent is `Estate`.
 */
function ResidentBuildings() {
  const t = useT();
  const { panel, scope } = useAuth();
  if (panel !== "resident") return null;

  return (
    <Section className="mt-8" title={t.settings.accessTitle}>
      <div className="flex flex-col gap-4">
        {scope.map((building) => (
          <Card key={building.orgId} padding="lg" className="flex flex-col gap-1">
            <p className="font-heading text-base font-semibold">{buildingLabel(building, t)}</p>
            {building.orgAddress ? (
              <p className="text-xs text-muted-foreground">{building.orgAddress}</p>
            ) : null}
            <p className="text-sm text-muted-foreground">
              {building.units.length === 0
                ? t.settings.accessNoUnit
                : building.units
                    .map((held) =>
                      fill(t.organization.unitLine, {
                        unit: held.unit ?? t.common.notAvailable,
                        role:
                          held.unitRole === "OWNER"
                            ? t.units.ownerInline
                            : t.units.tenantInline,
                      }),
                    )
                    .join(" · ")}
            </p>
          </Card>
        ))}
      </div>
    </Section>
  );
}

export default function DashboardPage() {
  const t = useT();
  const { panel, demoData } = useAuth();

  // Motions, proposals and the action log have no Core endpoint yet, so this read
  // is for the demo store. The sections above and below it work from what Core does
  // serve, and asking anyway would only put an error on the first screen.
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.getDashboard,
    enabled: demoData,
  });

  return (
    <PageContainer>
      <PageHeader
        title={t.dashboard.title}
        description={
          panel === "admin" ? t.admin.subtitle : t.dashboard.subtitleResident
        }
      />

      <ActiveUnit />
      <Estate />
      {demoData ? null : <ResidentBuildings />}

      {isLoading ? <LoadingState className="mt-6" rows={4} /> : null}

      {/* Everything above this line was assembled from endpoints that exist and
          stays on screen either way. `ErrorState` renders the backend's "not
          built yet" as a gap rather than a fault. */}
      {isError ? (
        <ErrorState className="mt-8" error={error} onRetry={() => refetch()} />
      ) : null}

      {data?.panel === "admin" ? <AdminView data={data} /> : null}
      {data?.panel === "resident" ? <ResidentView data={data} /> : null}
    </PageContainer>
  );
}
