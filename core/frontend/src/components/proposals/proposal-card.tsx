"use client";

import type { ReactNode } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";

import {
  RecordBody,
  RecordCard,
  RecordFooter,
  RecordMeta,
  RecordNote,
  RecordTitle,
} from "@/components/record-card";
import { OrgBadge } from "@/components/org-badge";
import { RelativeTime } from "@/components/relative-time";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Proposal, Reaction } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

/**
 * Presentational. The page owns the mutation and passes `onReact`; clicking
 * the currently selected reaction sends `null`, which clears it.
 *
 * Without `onReact` the counts still show but the buttons are inert — which is
 * exactly what administration should see: how much support an idea has, with no
 * way to add its own weight to it.
 *
 * `action` is the slot for whatever the current panel can do with a proposal,
 * so the card itself stays free of any notion of who is looking at it.
 *
 * The card deliberately is not a link: it holds buttons, and a button inside an
 * anchor is invalid markup with an ambiguous click target. The title carries
 * the link instead.
 */
export function ProposalCard({
  proposal,
  onReact,
  pending = false,
  action,
  className,
}: {
  proposal: Proposal;
  onReact?: (reaction: Reaction | null) => void;
  pending?: boolean;
  action?: ReactNode;
  className?: string;
}) {
  const t = useT();
  const isArchived = proposal.status === "archived";

  return (
    <RecordCard tone={isArchived ? "muted" : "default"} className={className}>
      <RecordMeta className="text-muted-foreground">
        <OrgBadge org={proposal.org} />
        <Badge variant="outline" className="font-normal">
          {fill(t.proposals.submittedBy, { unit: proposal.submittedByUnit })}
        </Badge>
        <RelativeTime iso={proposal.createdAt} />
        {isArchived ? (
          <Badge variant="secondary" className="ml-auto">
            {t.proposals.tabArchived}
          </Badge>
        ) : null}
      </RecordMeta>

      <RecordTitle href={routes.proposal(proposal.id)}>{proposal.title}</RecordTitle>

      <RecordBody clamp>{proposal.body}</RecordBody>

      {isArchived && proposal.archiveReason ? (
        <RecordNote label={t.proposals.archiveReason}>
          {proposal.archiveReason}
        </RecordNote>
      ) : null}

      <RecordFooter className="mt-4 gap-2">
        <Button
          variant={proposal.myReaction === "up" ? "default" : "outline"}
          size="sm"
          disabled={isArchived || pending || !onReact}
          aria-pressed={proposal.myReaction === "up"}
          aria-label={t.proposals.thumbsUp}
          onClick={() => onReact?.(proposal.myReaction === "up" ? null : "up")}
        >
          <ThumbsUp aria-hidden />
          {proposal.upCount}
        </Button>
        <Button
          variant={proposal.myReaction === "down" ? "default" : "outline"}
          size="sm"
          disabled={isArchived || pending || !onReact}
          aria-pressed={proposal.myReaction === "down"}
          aria-label={t.proposals.thumbsDown}
          onClick={() => onReact?.(proposal.myReaction === "down" ? null : "down")}
        >
          <ThumbsDown aria-hidden />
          {proposal.downCount}
        </Button>

        {action ? <div className="ml-auto">{action}</div> : null}
      </RecordFooter>
    </RecordCard>
  );
}
