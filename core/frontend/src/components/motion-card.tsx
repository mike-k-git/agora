import Link from "next/link";
import { CheckCircle2, CircleDashed, MinusCircle } from "lucide-react";

import { MotionStatusBadge, MotionTypeBadge } from "@/components/badges";
import { RelativeTime } from "@/components/relative-time";
import type { MotionSummary } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const VOTE_LABEL = {
  YES: t.motions.detail.voteYes,
  NO: t.motions.detail.voteNo,
  ABSTAIN: t.motions.detail.voteAbstain,
} as const;

/** One line telling the viewer where they personally stand on this motion. */
function VoteStatus({ motion }: { motion: MotionSummary }) {
  if (!motion.isEligible) {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <MinusCircle className="size-3.5" aria-hidden />
        {t.motions.notEligible}
      </span>
    );
  }
  if (motion.myVote) {
    return (
      <span className="flex items-center gap-1.5 font-medium text-primary">
        <CheckCircle2 className="size-3.5" aria-hidden />
        {fill(t.motions.youVoted, { choice: VOTE_LABEL[motion.myVote] })}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-muted-foreground">
      <CircleDashed className="size-3.5" aria-hidden />
      {t.motions.notVoted}
    </span>
  );
}

export function MotionCard({
  motion,
  className,
}: {
  motion: MotionSummary;
  className?: string;
}) {
  const isLive = motion.status === "OPEN";
  const isUpcoming = motion.status === "PUBLISHED";

  return (
    <Link
      href={routes.motion(motion.id)}
      className={cn(
        "group block rounded-xl border border-border bg-card p-4 transition-colors sm:p-5",
        "hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <MotionStatusBadge status={motion.status} />
        <MotionTypeBadge motionType={motion.motionType} />
        <span className="ml-auto text-xs text-muted-foreground">
          {fill(t.motions.quorumValue, { value: motion.quorumThreshold })}
        </span>
      </div>

      <h3 className="mt-3 font-heading text-base leading-snug font-semibold text-balance group-hover:text-primary">
        {motion.title}
      </h3>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
        <span className="text-muted-foreground">
          {isUpcoming ? t.motions.opens : t.motions.closes}{" "}
          <RelativeTime
            iso={isUpcoming ? motion.opensAt : motion.closesAt}
            className="text-foreground"
          />
        </span>
        {isLive || isUpcoming ? <VoteStatus motion={motion} /> : null}
      </div>
    </Link>
  );
}
