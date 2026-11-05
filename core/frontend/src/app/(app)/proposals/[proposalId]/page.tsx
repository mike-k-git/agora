"use client";

import { use, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowLeft, FilePlus2, ThumbsDown, ThumbsUp } from "lucide-react";

import { PageContainer } from "@/components/page-header";
import { RelativeTime } from "@/components/relative-time";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card } from "@/components/ui/card";
import { FormError, FormTextarea } from "@/components/ui/form-field";
import { useCan } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import type { Reaction } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

const MIN_REASON_LENGTH = 10;

export default function ProposalDetailPage({
  params,
}: {
  params: Promise<{ proposalId: string }>;
}) {
  const t = useT();
  const { proposalId } = use(params);
  const canReact = useCan("proposal:react");
  const canArchive = useCan("proposal:archive");
  const canDraftMotion = useCan("motion:create");
  const queryClient = useQueryClient();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [reason, setReason] = useState("");

  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: queryKeys.proposal(proposalId),
    queryFn: () => api.getProposal(proposalId),
  });

  function onMutated(updated: typeof data) {
    if (!updated) return;
    queryClient.setQueryData(queryKeys.proposal(proposalId), updated);
    queryClient.invalidateQueries({ queryKey: ["proposals"] });
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
  }

  const react = useMutation({
    mutationFn: (reaction: Reaction | null) => api.react(proposalId, reaction),
    onSuccess: onMutated,
  });

  const archive = useMutation({
    mutationFn: () => api.archiveProposal(proposalId, reason),
    onSuccess: (updated) => {
      onMutated(updated);
      queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      setArchiveOpen(false);
      setReason("");
    },
  });

  const isArchived = data?.status === "archived";

  /* Which of the two buttons is waiting, so only that one spins. `variables`
     is null when a reaction is being withdrawn, and the button being waited on
     is then the one currently pressed. */
  const pendingReaction = react.isPending
    ? (react.variables ?? data?.myReaction ?? null)
    : null;

  return (
    <PageContainer className="max-w-3xl">
      <Button variant="ghost" size="sm" render={<Link href={routes.proposals} />}>
        <ArrowLeft aria-hidden />
        {t.proposals.title}
      </Button>

      {isPending ? <LoadingState className="mt-4" rows={2} /> : null}
      {isError ? (
        <ErrorState className="mt-4" error={error} onRetry={() => refetch()} />
      ) : null}

      {data ? (
        <article className="mt-4 flex flex-col gap-6">
          <header>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline" className="font-normal">
                {fill(t.proposals.submittedBy, { unit: data.submittedByUnit })}
              </Badge>
              <RelativeTime iso={data.createdAt} />
              {isArchived ? (
                <Badge variant="secondary">{t.proposals.tabArchived}</Badge>
              ) : null}
            </div>
            <h1 className="mt-3 font-heading text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
              {data.title}
            </h1>
          </header>

          <p className="font-doc text-base leading-relaxed text-pretty">{data.body}</p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={data.myReaction === "up" ? "default" : "outline"}
              disabled={isArchived || react.isPending || !canReact}
              loading={pendingReaction === "up"}
              aria-pressed={data.myReaction === "up"}
              aria-label={t.proposals.thumbsUp}
              onClick={() => react.mutate(data.myReaction === "up" ? null : "up")}
            >
              <ThumbsUp aria-hidden />
              {data.upCount}
            </Button>
            <Button
              variant={data.myReaction === "down" ? "default" : "outline"}
              disabled={isArchived || react.isPending || !canReact}
              loading={pendingReaction === "down"}
              aria-pressed={data.myReaction === "down"}
              aria-label={t.proposals.thumbsDown}
              onClick={() => react.mutate(data.myReaction === "down" ? null : "down")}
            >
              <ThumbsDown aria-hidden />
              {data.downCount}
            </Button>
            {isArchived ? (
              <span className="text-xs text-muted-foreground">
                {t.proposals.reactionLocked}
              </span>
            ) : !canReact ? (
              <span className="text-xs text-muted-foreground text-pretty">
                {t.panel.proposalsAreResidentOnly}
              </span>
            ) : null}
          </div>

          {react.isError ? <ErrorState error={react.error} /> : null}

          {isArchived && data.archiveReason ? (
            <Card variant="subtle">
              <p className="text-xs font-medium text-muted-foreground">
                {t.proposals.archiveReason}
              </p>
              <p className="mt-1.5 text-sm text-pretty">{data.archiveReason}</p>
              {data.archivedAt ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  {fill(t.proposals.archivedOn, { date: formatDate(data.archivedAt, t) })}
                </p>
              ) : null}
            </Card>
          ) : null}

          {canArchive && !isArchived ? (
            <Card variant="dashed">
              <h2 className="font-heading text-sm font-semibold">
                {t.motions.detail.adminActions}
              </h2>
              <div className="mt-3 flex flex-wrap gap-2">
                {/* The proposal is copied into the motion, not linked to it:
                    the building votes on the motion's words, and editing the
                    proposal later must not change what was voted on. */}
                {canDraftMotion ? (
                  <Button
                    variant="outline"
                    render={
                      <Link href={`${routes.motionsNew}?fromProposal=${proposalId}`} />
                    }
                  >
                    <FilePlus2 aria-hidden />
                    {t.admin.createMotionFrom}
                  </Button>
                ) : null}
                <Button variant="destructive" onClick={() => setArchiveOpen(true)}>
                  <Archive aria-hidden />
                  {t.proposals.archive}
                </Button>
              </div>
            </Card>
          ) : null}
        </article>
      ) : null}

      <Dialog open={archiveOpen} onOpenChange={setArchiveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t.proposals.archiveTitle}</DialogTitle>
            <DialogDescription>{t.proposals.archiveDescription}</DialogDescription>
          </DialogHeader>

          <FormTextarea
            label={t.proposals.archiveReason}
            rows={4}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t.proposals.archiveReasonPlaceholder}
          />

          {archive.isError ? (
            <FormError>{archive.error.message}</FormError>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setArchiveOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={reason.trim().length < MIN_REASON_LENGTH}
              loading={archive.isPending}
              onClick={() => archive.mutate()}
            >
              {t.proposals.archiveConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
