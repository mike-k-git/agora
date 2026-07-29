"use client";

import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Ban, Paperclip } from "lucide-react";

import { MotionStatusBadge, MotionTypeBadge } from "@/components/badges";
import { AmendmentView } from "@/components/motions/amendment-view";
import { MotionAdminActions } from "@/components/motions/motion-admin-actions";
import { MotionResult } from "@/components/motions/motion-result";
import { VotingPanel } from "@/components/motions/voting-panel";
import { PageContainer, Section } from "@/components/page-header";
import { RelativeTime } from "@/components/relative-time";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { MotionDetail } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { fill, t } from "@/lib/i18n";
import { routes } from "@/lib/routes";

function ChoiceMeaning({ motion }: { motion: MotionDetail }) {
  const rows = [
    { label: t.motions.detail.meansYes, text: motion.choiceMeaning.yes },
    { label: t.motions.detail.meansNo, text: motion.choiceMeaning.no },
    { label: t.motions.detail.meansAbstain, text: motion.choiceMeaning.abstain },
  ];

  return (
    <Section title={t.motions.detail.whatItMeans}>
      <dl className="divide-y divide-border rounded-xl border border-border bg-card">
        {rows.map((row) => (
          <div key={row.label} className="grid gap-1 p-4 sm:grid-cols-[8rem_1fr] sm:gap-4">
            <dt className="text-sm font-medium">{row.label}</dt>
            <dd className="text-sm text-muted-foreground text-pretty">{row.text}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

export default function MotionDetailPage({
  params,
}: {
  params: Promise<{ motionId: string }>;
}) {
  // `use` unwraps the params promise inside a client component.
  const { motionId } = use(params);
  const canVote = useCan("motion:vote");
  const canAdminister = useCan("motion:cancel");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.motion(motionId),
    queryFn: () => api.getMotion(motionId),
  });

  return (
    <PageContainer>
      <Button variant="ghost" size="sm" render={<Link href={routes.motions} />}>
        <ArrowLeft aria-hidden />
        {t.motions.title}
      </Button>

      {isPending ? <LoadingState className="mt-4" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-4" message={error.message} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <article className="mt-4 flex flex-col gap-8">
          <header>
            <div className="flex flex-wrap items-center gap-2">
              <MotionStatusBadge status={data.status} />
              <MotionTypeBadge motionType={data.motionType} />
              <span className="text-xs text-muted-foreground">
                {fill(t.motions.quorumValue, { value: data.quorumThreshold })}
              </span>
            </div>

            <h1 className="mt-3 font-heading text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-3xl">
              {data.title}
            </h1>

            <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
              <div className="flex gap-1.5">
                <dt>{t.motions.opens}</dt>
                <dd className="text-foreground">{formatDateTime(data.opensAt)}</dd>
              </div>
              <div className="flex gap-1.5">
                <dt>{t.motions.closes}</dt>
                <dd className="text-foreground">
                  <RelativeTime iso={data.closesAt} />
                </dd>
              </div>
            </dl>
          </header>

          {data.status === "SEAL_FAILED" ? (
            <p
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
            >
              {t.motions.detail.sealFailedNotice}
            </p>
          ) : null}

          {data.cancellationReason ? (
            <div className="rounded-xl border border-border bg-muted/50 p-4">
              <p className="flex items-center gap-2 text-sm font-medium">
                <Ban className="size-4" aria-hidden />
                {t.motions.detail.cancelled}
              </p>
              <p className="mt-1.5 text-sm text-muted-foreground text-pretty">
                {data.cancellationReason}
              </p>
            </div>
          ) : null}

          <p className="font-doc text-base leading-relaxed text-pretty">
            {data.description}
          </p>

          {data.amendment ? <AmendmentView amendment={data.amendment} /> : null}

          <ChoiceMeaning motion={data} />

          {data.attachment ? (
            <Section title={t.motions.detail.attachment}>
              <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-4">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm">
                  {data.attachment.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {data.attachment.sizeLabel}
                </span>
              </div>
            </Section>
          ) : null}

          {/* Voting is a resident act. Administration runs the vote and does
              not take part in it, so the ballot is simply absent here rather
              than disabled — with a line saying where it went. */}
          {canVote ? (
            <VotingPanel motion={data} />
          ) : data.status === "OPEN" ? (
            <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground text-pretty">
              {t.motions.detail.votingIsResidentOnly}
            </p>
          ) : null}

          {data.decision ? <MotionResult decision={data.decision} /> : null}

          {canAdminister ? <MotionAdminActions motion={data} /> : null}
        </article>
      ) : null}
    </PageContainer>
  );
}
