"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Ban, Paperclip } from "lucide-react";

import { MotionStatusBadge, MotionTypeBadge } from "@/components/badges";
import { AmendmentView } from "@/components/motions/amendment-view";
import { BallotPanel } from "@/components/motions/ballot-panel";
import { MotionAdminActions } from "@/components/motions/motion-admin-actions";
import { MotionDraftActions } from "@/components/motions/motion-draft-actions";
import { MotionResult } from "@/components/motions/motion-result";
import { SealedResult } from "@/components/motions/sealed-result";
import { PageContainer, Section } from "@/components/page-header";
import { DateTime, RelativeTime, useHasPassed } from "@/components/relative-time";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth, useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { MotionDetail, MotionStatus } from "@/lib/api/types";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import type { MotionView } from "@/lib/schemas/motion-draft";
import { useT } from "@/lib/i18n/provider";

const ASKS_FOR_RESULT: Record<MotionStatus, boolean> = {
  DRAFT: false,
  IN_PROGRESS: false,
  PUBLISHED: false,
  OPEN: false,
  SEAL_IN_PROGRESS: true,
  CLOSED_YES: true,
  CLOSED_NO: true,
  CANCELLED_NO_QUORUM: true,
  CANCELLED_BY_ADMIN: true,
  SEAL_FAILED: true,
};

function ChoiceMeaning({ motion }: { motion: MotionDetail }) {
  const t = useT();
  const rows = [
    { label: t.motions.detail.meansYes, text: motion.choiceMeaning.yes },
    { label: t.motions.detail.meansNo, text: motion.choiceMeaning.no },
    { label: t.motions.detail.meansAbstain, text: motion.choiceMeaning.abstain },
  ].filter((row) => row.text !== "");

  if (rows.length === 0) return null;

  return (
    <Section title={t.motions.detail.whatItMeans}>
      <Card render={<dl />} padding="none" className="divide-y divide-border">
        {rows.map((row) => (
          <div key={row.label} className="grid gap-1 p-4 sm:grid-cols-[8rem_1fr] sm:gap-4">
            <dt className="text-sm font-medium">{row.label}</dt>
            <dd className="text-sm text-muted-foreground text-pretty">{row.text}</dd>
          </div>
        ))}
      </Card>
    </Section>
  );
}

/**
 * Results and bylaw changes, which Core does not serve yet. In the demo they come from
 * the store. Against Core a motion past its draft says plainly that this part is not
 * available, not that nobody voted.
 */
function MotionShowroom({ motion }: { motion: MotionView }) {
  const t = useT();
  const canAdminister = useCan("motion:cancel");
  const { demoData } = useAuth();

  // Asked of the demo store only: against Core the route always answers 501, which
  // would put an error in the console of every motion just to learn that.
  const { data, isError } = useQuery({
    queryKey: queryKeys.motionShowroom(motion.id),
    queryFn: () => api.getMotionShowroom(motion.id),
    retry: false,
    enabled: demoData,
  });

  if (isError || !demoData) {
    // An open motion has its ballot on the page, and that says for itself what works.
    if (motion.status === "DRAFT" || motion.status === "OPEN") return null;
    if (!demoData && ASKS_FOR_RESULT[motion.status])
      return <SealedResult motionId={motion.id} orgId={motion.orgId} status={motion.status} />;
    return (
      <Card render={<p />} className="text-sm text-muted-foreground text-pretty">
        {t.motions.detail.votingNotAvailable}
      </Card>
    );
  }
  if (!data) return null;

  return (
    <>
      {data.cancellationReason ? (
        <Card variant="subtle">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Ban className="size-4" aria-hidden />
            {t.motions.detail.cancelled}
          </p>
          <p className="mt-1.5 text-sm text-muted-foreground text-pretty">
            {data.cancellationReason}
          </p>
        </Card>
      ) : null}

      {data.amendment ? <AmendmentView amendment={data.amendment} /> : null}

      <ChoiceMeaning motion={data} />

      {data.attachment ? (
        <Section title={t.motions.detail.attachment}>
          <Card className="flex items-center gap-3">
            <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-sm">{data.attachment.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {data.attachment.sizeLabel}
            </span>
          </Card>
        </Section>
      ) : null}

      {data.decision ? <MotionResult decision={data.decision} /> : null}

      {canAdminister ? <MotionAdminActions motion={data} /> : null}
    </>
  );
}

/** "Closes in 2 hours", and "Closed" once the moment passes, by the browser's clock. */
function ClosingTime({ iso }: { iso: string }) {
  const t = useT();
  const closed = useHasPassed(iso);

  return (
    <div className="flex gap-1.5">
      <dt>{closed ? t.motions.closed : t.motions.closes}</dt>
      <dd className="text-foreground">
        <RelativeTime iso={iso} />
      </dd>
    </div>
  );
}

/**
 * One motion, read through TanStack Query. On a full page load the server has usually
 * put the motion in the cache already (`readMotionForRender`), so the first HTML holds it
 * and the loading state never shows. Otherwise this asks the Route Handler itself.
 */
export function MotionDetail({ motionId }: { motionId: string }) {
  const t = useT();
  const canCreate = useCan("motion:create");
  const canVote = useCan("motion:vote");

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

      {/* The motion's title is the heading once it has loaded. Until then, or when it
          cannot load, the page still needs one for a screen reader to land on. */}
      {data ? null : <h1 className="sr-only">{t.motions.title}</h1>}

      {isPending ? <LoadingState className="mt-4" rows={3} /> : null}
      {isError ? (
        <ErrorState className="mt-4" error={error} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <article className="mt-4 flex flex-col gap-8">
          <header>
            <div className="flex flex-wrap items-center gap-2">
              <MotionStatusBadge status={data.status} />
              <MotionTypeBadge motionType={data.voteType} />
              <span className="text-xs text-muted-foreground">
                {fill(t.motions.quorumValue, { value: data.quorumPercent })}
              </span>
              <span className="text-xs text-muted-foreground">
                {fill(t.motions.passingValue, { value: data.passingPercent })}
              </span>
            </div>

            <h1 className="mt-3 font-heading text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-3xl">
              {data.title}
            </h1>

            <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
              <div className="flex gap-1.5">
                <dt>{t.motions.opens}</dt>
                <dd className="text-foreground">
                  <DateTime iso={data.opensAt} />
                </dd>
              </div>
              <ClosingTime iso={data.closesAt} />
            </dl>
          </header>

          {/* Published is a reading period. Only Core confirming OPEN starts a vote. */}
          {data.status === "PUBLISHED" ? (
            <Card render={<p />} variant="subtle" className="text-sm text-pretty">
              {t.motions.detail.publishedNotice}
            </Card>
          ) : null}

          {data.status === "SEAL_FAILED" ? (
            <Card
              render={<p />}
              role="alert"
              variant="destructive"
              className="text-sm text-destructive"
            >
              {t.motions.detail.sealFailedNotice}
            </Card>
          ) : null}

          <p className="font-doc text-base leading-relaxed text-pretty">{data.description}</p>

          {data.isEditableDraft && canCreate ? <MotionDraftActions motion={data} /> : null}

          {/* Voting is a resident act. Administration runs the vote and does not take
              part in it, so the ballot is absent here, with a line saying where it went. */}
          {data.status === "OPEN" ? (
            canVote ? (
              <BallotPanel motion={data} />
            ) : (
              <Card render={<p />} className="text-sm text-muted-foreground text-pretty">
                {t.motions.detail.votingIsResidentOnly}
              </Card>
            )
          ) : null}

          <MotionShowroom motion={data} />
        </article>
      ) : null}
    </PageContainer>
  );
}
