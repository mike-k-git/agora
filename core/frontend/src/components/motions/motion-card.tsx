"use client";

import { CheckCircle2, CircleDashed, MinusCircle } from "lucide-react";

import { MotionStatusBadge, MotionTypeBadge } from "@/components/badges";
import {
  RecordCard,
  RecordFooter,
  RecordMeta,
  RecordTitle,
} from "@/components/record-card";
import { OrgBadge } from "@/components/org-badge";
import { RelativeTime } from "@/components/relative-time";
import type { MotionSummary, VoteChoice } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill } from "@/lib/i18n";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const voteLabel = (t: Dictionary) => ({
  YES: t.motions.detail.voteYes,
  NO: t.motions.detail.voteNo,
  ABSTAIN: t.motions.detail.voteAbstain,
}) as const;

/** One line telling the viewer where they personally stand on this motion. */
function VoteStatus({ motion }: { motion: MotionSummary }) {
  const t = useT();
  if (!motion.isEligible) {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <MinusCircle className="size-3.5" aria-hidden />
        {t.motions.notEligible}
      </span>
    );
  }
  // One ballot has a choice worth naming. Several have a count: naming one of
  // them would suggest it stands for the rest, and they can differ.
  const cast = motion.myBallots.filter((ballot) => ballot.choice !== null);
  const several = motion.myBallots.length > 1;

  if (cast.length > 0) {
    return (
      <span className="flex items-center gap-1.5 font-medium text-primary">
        <CheckCircle2 className="size-3.5" aria-hidden />
        {several
          ? fill(t.motions.youVotedUnits, {
              voted: cast.length,
              total: motion.myBallots.length,
            })
          : fill(t.motions.youVoted, {
              choice: voteLabel(t)[cast[0].choice as VoteChoice],
            })}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-muted-foreground">
      <CircleDashed className="size-3.5" aria-hidden />
      {several
        ? fill(t.motions.notVotedUnits, { count: motion.myBallots.length })
        : t.motions.notVoted}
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
  const t = useT();
  const isLive = motion.status === "OPEN";
  const isUpcoming = motion.status === "PUBLISHED";

  return (
    <RecordCard href={routes.motion(motion.id)} className={className}>
      <RecordMeta>
        <OrgBadge org={motion.org} />
        <MotionStatusBadge status={motion.status} />
        <MotionTypeBadge motionType={motion.motionType} />
        <span className="ml-auto text-muted-foreground">
          {fill(t.motions.quorumValue, { value: motion.quorumThreshold })}
        </span>
      </RecordMeta>

      <RecordTitle>{motion.title}</RecordTitle>

      <RecordFooter className="text-xs">
        <span className="text-muted-foreground">
          {isUpcoming ? t.motions.opens : t.motions.closes}{" "}
          <RelativeTime
            iso={isUpcoming ? motion.opensAt : motion.closesAt}
            className="text-foreground"
          />
        </span>
        {isLive || isUpcoming ? <VoteStatus motion={motion} /> : null}
      </RecordFooter>
    </RecordCard>
  );
}
