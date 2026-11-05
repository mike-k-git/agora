"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { MotionStatusBadge, MotionTypeBadge } from "@/components/badges";
import { OrgBadge } from "@/components/org-badge";
import { RelativeTime } from "@/components/relative-time";
import { isPast } from "@/lib/format";
import { routes } from "@/lib/routes";
import type { MotionView } from "@/lib/schemas/motion-draft";
import { useT } from "@/lib/i18n/provider";

/**
 * A motion in a list: what it is, where it is in its life, and the next date
 * that matters. Core sends no ballots or turnout, so a row says nothing of them.
 */
export function MotionRow({ motion }: { motion: MotionView }) {
  const t = useT();
  const beforeOpening = motion.status === "DRAFT" || motion.status === "PUBLISHED";

  return (
    <Link
      href={routes.motion(motion.id)}
      className="group flex items-center gap-3 border-b border-border px-4 py-3 transition-colors last:border-b-0 hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium group-hover:text-primary">
          {motion.title}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <OrgBadge org={{ id: motion.orgId, name: motion.orgName ?? "" }} />
          <MotionStatusBadge status={motion.status} />
          <MotionTypeBadge motionType={motion.voteType} />
          <span className="text-xs text-muted-foreground">
            {beforeOpening ? t.motions.opens : isPast(motion.closesAt) ? t.motions.closed : t.motions.closes}{" "}
            <RelativeTime iso={beforeOpening ? motion.opensAt : motion.closesAt} />
          </span>
        </span>
      </span>

      <ChevronRight
        className="size-4 shrink-0 text-muted-foreground group-hover:text-primary"
        aria-hidden
      />
    </Link>
  );
}
