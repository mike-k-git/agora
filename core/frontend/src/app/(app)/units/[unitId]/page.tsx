"use client";

import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Minus } from "lucide-react";

import { PageContainer, Section } from "@/components/page-header";
import { DeleteUnitButton } from "@/components/units/delete-unit-button";
import { ResidentSeat } from "@/components/units/resident-seat";
import { ErrorState, LoadingState } from "@/components/states";
import { WrongPanel } from "@/components/wrong-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { UnitParticipation, VoteChoice } from "@/lib/api/types";
import { formatDate, percentage } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const voteLabel = (t: Dictionary): Record<VoteChoice, string> => ({
  YES: t.motions.detail.voteYes,
  NO: t.motions.detail.voteNo,
  ABSTAIN: t.motions.detail.voteAbstain,
});

function ParticipationRow({ entry }: { entry: UnitParticipation }) {
  const t = useT();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-3 last:border-b-0">
      <span
        aria-hidden
        className={
          entry.participated
            ? "grid size-5 shrink-0 place-items-center rounded-full bg-primary/15 text-primary"
            : "grid size-5 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"
        }
      >
        {entry.participated ? (
          <Check className="size-3" />
        ) : (
          <Minus className="size-3" />
        )}
      </span>

      <Link
        href={routes.motion(entry.motionId)}
        className="min-w-0 flex-1 basis-48 truncate text-sm hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {entry.motionTitle}
      </Link>

      {entry.ownChoice ? (
        <Badge variant="secondary">
          {fill(t.units.detail.yourChoice, { choice: voteLabel(t)[entry.ownChoice] })}
        </Badge>
      ) : (
        <span className="text-xs text-muted-foreground">
          {entry.participated
            ? t.units.detail.participated
            : t.units.detail.didNotParticipate}
        </span>
      )}

      {entry.sealedAt ? (
        <span className="text-xs text-muted-foreground">
          {formatDate(entry.sealedAt, t)}
        </span>
      ) : null}
    </li>
  );
}

export default function UnitDetailPage({
  params,
}: {
  params: Promise<{ unitId: string }>;
}) {
  const t = useT();
  const { unitId } = use(params);
  const canView = useCan("resident:view");
  const canAssign = useCan("resident:assign");
  const canDelete = useCan("unit:delete");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.unit(unitId),
    queryFn: () => api.getUnit(unitId),
    enabled: canView,
  });

  // The share is a proportion of the building, so it needs the other units.
  // Usually already in cache from the directory the viewer arrived through.
  const { data: units } = useQuery({
    queryKey: queryKeys.units,
    queryFn: api.getUnits,
    enabled: canView,
  });

  // The share is of this unit's own building, never of every building the
  // administrator happens to cover.
  const totalWeight =
    units
      ?.filter((u) => u.status === "active" && u.org.id === data?.org.id)
      .reduce((sum, u) => sum + (u.votingWeight ?? 0), 0) ?? 0;

  if (!canView) {
    return (
      <PageContainer className="max-w-3xl">
        <div className="mt-4">
          <WrongPanel />
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer className="max-w-3xl">
      <Button variant="ghost" size="sm" render={<Link href={routes.units} />}>
        <ArrowLeft aria-hidden />
        {t.units.title}
      </Button>

      {isPending ? <LoadingState className="mt-4" rows={2} /> : null}
      {isError ? (
        <ErrorState className="mt-4" error={error} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <article className="mt-4 flex flex-col gap-8">
          <header>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">
                {t.units.unit} {data.unitNumber}
              </h1>
              {data.isOwnUnit ? (
                <Badge variant="secondary">{t.units.yourUnit}</Badge>
              ) : null}
              {data.status === "inactive" ? (
                <Badge variant="outline" className="text-muted-foreground">
                  {t.units.statusInactive}
                </Badge>
              ) : null}
            </div>

            <Card render={<dl />} className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted-foreground">{t.units.owner}</dt>
                <dd className="mt-0.5 text-sm">
                  {data.ownerName ?? t.units.noOwner}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t.units.tenant}</dt>
                <dd className="mt-0.5 text-sm">
                  {data.tenantName ?? t.units.noTenant}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{t.units.weight}</dt>
                <dd className="mt-0.5 text-sm tabular-nums">
                  {data.status === "inactive" || data.votingWeight === null
                    ? t.common.notAvailable
                    : fill(t.units.weightShare, {
                        value: percentage(data.votingWeight, totalWeight),
                      })}
                </dd>
              </div>
            </Card>
          </header>

          {canAssign ? (
            <Section title={t.units.manage}>
              {data.status === "inactive" ? (
                <Card
                  render={<p />}
                  variant="subtle"
                  className="text-sm text-muted-foreground text-pretty"
                >
                  {t.units.inactiveNotice}
                </Card>
              ) : null}
              <Card padding="none">
                <ResidentSeat unit={data} role="owner" />
                <ResidentSeat unit={data} role="tenant" />
              </Card>
              {canDelete ? <DeleteUnitButton unit={data} /> : null}
            </Section>
          ) : null}

          <Section title={t.units.detail.participation}>
            {data.participation.length === 0 ? (
              <Card render={<p />} className="text-sm text-muted-foreground">
                {t.units.detail.participationEmpty}
              </Card>
            ) : (
              <>
                <Card render={<ul />} padding="none">
                  {data.participation.map((entry) => (
                    <ParticipationRow key={entry.motionId} entry={entry} />
                  ))}
                </Card>
                {!data.isOwnUnit ? (
                  <p className="text-xs text-muted-foreground">
                    {t.units.detail.choicePrivate}
                  </p>
                ) : null}
              </>
            )}
          </Section>
        </article>
      ) : null}
    </PageContainer>
  );
}
