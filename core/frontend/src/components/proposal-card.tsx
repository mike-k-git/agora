import Link from "next/link";
import { ThumbsDown, ThumbsUp } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RelativeTime } from "@/components/relative-time";
import type { Proposal, Reaction } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Presentational. The page owns the mutation and passes `onReact`; clicking
 * the currently selected reaction sends `null`, which clears it.
 */
export function ProposalCard({
  proposal,
  onReact,
  pending = false,
  className,
}: {
  proposal: Proposal;
  onReact?: (reaction: Reaction | null) => void;
  pending?: boolean;
  className?: string;
}) {
  const isArchived = proposal.status === "archived";

  return (
    <article
      className={cn(
        "rounded-xl border border-border bg-card p-4 sm:p-5",
        isArchived && "bg-card/50",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="outline" className="font-normal">
          {fill(t.proposals.submittedBy, { unit: proposal.submittedByUnit })}
        </Badge>
        <RelativeTime iso={proposal.createdAt} />
        {isArchived ? (
          <Badge variant="secondary" className="ml-auto">
            {t.proposals.tabArchived}
          </Badge>
        ) : null}
      </div>

      <h3 className="mt-3 font-heading text-base leading-snug font-semibold text-balance">
        <Link
          href={routes.proposal(proposal.id)}
          className="hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          {proposal.title}
        </Link>
      </h3>
      <p className="mt-1.5 line-clamp-3 text-sm text-muted-foreground text-pretty">
        {proposal.body}
      </p>

      {isArchived && proposal.archiveReason ? (
        <div className="mt-3 rounded-lg border border-border bg-muted/50 p-3">
          <p className="text-xs font-medium text-muted-foreground">
            {t.proposals.archiveReason}
          </p>
          <p className="mt-1 text-sm text-pretty">{proposal.archiveReason}</p>
        </div>
      ) : null}

      <div className="mt-4 flex items-center gap-2">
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
      </div>
    </article>
  );
}
