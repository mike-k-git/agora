import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import type {
  ClauseStatus,
  MotionStatus,
  MotionType,
  NotificationType,
  SearchResultType,
} from "@/lib/api/types";

const MOTION_STATUS_LABEL: Record<MotionStatus, string> = {
  DRAFT: t.motions.statusDraft,
  PUBLISHED: t.motions.statusPublished,
  OPEN: t.motions.statusOpen,
  CLOSED_YES: t.motions.statusClosedYes,
  CLOSED_NO: t.motions.statusClosedNo,
  CANCELLED: t.motions.statusCancelled,
  SEAL_FAILED: t.motions.statusSealFailed,
};

/**
 * Status colour is semantic, not decorative: open votes are the only thing
 * that needs the accent, failures are the only thing that needs alarm.
 */
const MOTION_STATUS_CLASS: Record<MotionStatus, string> = {
  DRAFT: "bg-muted text-muted-foreground",
  PUBLISHED: "bg-secondary text-secondary-foreground",
  OPEN: "bg-primary text-primary-foreground",
  CLOSED_YES: "bg-accent text-accent-foreground border border-primary/30",
  CLOSED_NO: "bg-muted text-muted-foreground border border-border",
  CANCELLED: "bg-muted text-muted-foreground line-through decoration-1",
  SEAL_FAILED: "bg-destructive/10 text-destructive",
};

export function MotionStatusBadge({
  status,
  className,
}: {
  status: MotionStatus;
  className?: string;
}) {
  return (
    <Badge className={cn(MOTION_STATUS_CLASS[status], className)}>
      {MOTION_STATUS_LABEL[status]}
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
  return (
    <Badge variant="outline" className={cn("font-normal", className)}>
      {motionType === "OWNER_VOTING" ? t.motions.typeOwner : t.motions.typeTenant}
    </Badge>
  );
}

const CLAUSE_STATUS_LABEL: Record<ClauseStatus, string> = {
  active: t.bylaws.statusActive,
  superseded: t.bylaws.statusSuperseded,
  repealed: t.bylaws.statusRepealed,
};

export function ClauseStatusBadge({
  status,
  className,
}: {
  status: ClauseStatus;
  className?: string;
}) {
  return (
    <Badge
      variant={status === "active" ? "secondary" : "outline"}
      className={cn(status !== "active" && "text-muted-foreground", className)}
    >
      {CLAUSE_STATUS_LABEL[status]}
    </Badge>
  );
}

const NOTIFICATION_TYPE_LABEL: Record<NotificationType, string> = {
  MOTION_PUBLISHED: t.notifications.typeMotionPublished,
  VOTING_OPENED: t.notifications.typeVotingOpened,
  VOTING_CLOSING_SOON: t.notifications.typeVotingClosingSoon,
  MOTION_RESULT: t.notifications.typeMotionResult,
  PROPOSAL_ARCHIVED: t.notifications.typeProposalArchived,
  UNIT_LIST_CHANGED: t.notifications.typeUnitListChanged,
};

export function NotificationTypeBadge({ type }: { type: NotificationType }) {
  return (
    <Badge variant="outline" className="font-normal text-muted-foreground">
      {NOTIFICATION_TYPE_LABEL[type]}
    </Badge>
  );
}

const SEARCH_TYPE_LABEL: Record<SearchResultType, string> = {
  bylaw: t.search.typeBylaw,
  motion: t.search.typeMotion,
  resident: t.search.typeResident,
};

export function SearchTypeBadge({ type }: { type: SearchResultType }) {
  return <Badge variant="secondary">{SEARCH_TYPE_LABEL[type]}</Badge>;
}
