"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type {
  ClauseStatus,
  MotionStatus,
  MotionType,
  NotificationType,
  SearchResultType,
} from "@/lib/api/types";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const motionStatusLabel = (t: Dictionary): Record<MotionStatus, string> => ({
  DRAFT: t.motions.statusDraft,
  IN_PROGRESS: t.motions.statusInProgress,
  PUBLISHED: t.motions.statusPublished,
  OPEN: t.motions.statusOpen,
  SEAL_IN_PROGRESS: t.motions.statusSealInProgress,
  CLOSED_YES: t.motions.statusClosedYes,
  CLOSED_NO: t.motions.statusClosedNo,
  CANCELLED_NO_QUORUM: t.motions.statusCancelledNoQuorum,
  CANCELLED_BY_ADMIN: t.motions.statusCancelledByAdmin,
  SEAL_FAILED: t.motions.statusSealFailed,
});

/**
 * Status colour is semantic, not decorative. Four meanings, and no more:
 *
 *   green   the vote is open — the only thing anyone can act on
 *   amber   something is in flight and could still fail
 *   red     it failed
 *   grey    settled, one way or another
 *
 * The two cancellations share the struck-through grey because they read the
 * same to a resident: this vote is not happening. Which of the two it was is
 * carried by the label, not the colour.
 */
const MOTION_STATUS_CLASS: Record<MotionStatus, string> = {
  DRAFT: "bg-muted text-muted-foreground",
  IN_PROGRESS: "bg-warning/15 text-warning",
  PUBLISHED: "bg-secondary text-secondary-foreground",
  OPEN: "bg-primary text-primary-foreground",
  SEAL_IN_PROGRESS: "bg-warning/15 text-warning",
  CLOSED_YES: "bg-accent text-accent-foreground border border-primary/30",
  CLOSED_NO: "bg-muted text-muted-foreground border border-border",
  CANCELLED_NO_QUORUM: "bg-muted text-muted-foreground line-through decoration-1",
  CANCELLED_BY_ADMIN: "bg-muted text-muted-foreground line-through decoration-1",
  SEAL_FAILED: "bg-destructive/10 text-destructive",
};

export function MotionStatusBadge({
  status,
  className,
}: {
  status: MotionStatus;
  className?: string;
}) {
  const t = useT();
  return (
    <Badge className={cn(MOTION_STATUS_CLASS[status], className)}>
      {motionStatusLabel(t)[status]}
    </Badge>
  );
}

export function MotionTypeBadge({
  motionType,
  className,
}: {
  motionType: MotionType;
  className?: string;
}) {
  const t = useT();
  return (
    <Badge variant="outline" className={cn("font-normal", className)}>
      {motionType === "OWNER_VOTING" ? t.motions.typeOwner : t.motions.typeTenant}
    </Badge>
  );
}

const clauseStatusLabel = (t: Dictionary): Record<ClauseStatus, string> => ({
  active: t.bylaws.statusActive,
  superseded: t.bylaws.statusSuperseded,
  repealed: t.bylaws.statusRepealed,
});

export function ClauseStatusBadge({
  status,
  className,
}: {
  status: ClauseStatus;
  className?: string;
}) {
  const t = useT();
  return (
    <Badge
      variant={status === "active" ? "secondary" : "outline"}
      className={cn(status !== "active" && "text-muted-foreground", className)}
    >
      {clauseStatusLabel(t)[status]}
    </Badge>
  );
}

const notificationTypeLabel = (t: Dictionary): Record<NotificationType, string> => ({
  MOTION_PUBLISHED: t.notifications.typeMotionPublished,
  VOTING_OPENED: t.notifications.typeVotingOpened,
  VOTING_CLOSING_SOON: t.notifications.typeVotingClosingSoon,
  MOTION_RESULT: t.notifications.typeMotionResult,
  PROPOSAL_ARCHIVED: t.notifications.typeProposalArchived,
  UNIT_LIST_CHANGED: t.notifications.typeUnitListChanged,
});

export function NotificationTypeBadge({ type }: { type: NotificationType }) {
  const t = useT();
  return (
    <Badge variant="outline" className="font-normal text-muted-foreground">
      {notificationTypeLabel(t)[type]}
    </Badge>
  );
}

const searchTypeLabel = (t: Dictionary): Record<SearchResultType, string> => ({
  bylaw: t.search.typeBylaw,
  motion: t.search.typeMotion,
  resident: t.search.typeResident,
});

export function SearchTypeBadge({ type }: { type: SearchResultType }) {
  const t = useT();
  return <Badge variant="secondary">{searchTypeLabel(t)[type]}</Badge>;
}
