"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { MotionStatusBadge, MotionTypeBadge } from "@/components/badges";
import { OrgBadge } from "@/components/org-badge";
import { RelativeTime } from "@/components/relative-time";
import type { MotionSummary } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

/**
 * A motion as administration sees it: what it is, where it is in its life, and
 * when the window closes.
 *
 * Pointedly not `MotionCard`. That card answers "have you voted yet", which is
 * a resident's question — and answering it here would put the viewer's own
 * ballot on an administrative screen, mixing the two roles the panels exist to
 * keep apart.
 */
export function MotionAdminRow({ motion }: { motion: MotionSummary }) {
  const t = useT();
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
          <OrgBadge org={motion.org} />
          <MotionStatusBadge status={motion.status} />
          <MotionTypeBadge motionType={motion.motionType} />
          <span className="text-xs text-muted-foreground">
            {t.motions.closes} <RelativeTime iso={motion.closesAt} />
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
