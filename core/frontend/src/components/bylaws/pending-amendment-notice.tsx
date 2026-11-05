"use client";

import Link from "next/link";
import { CircleDot } from "lucide-react";

import { InlineDiff } from "@/components/motions/inline-diff";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { PendingAmendment } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { routes } from "@/lib/routes";
import { useT } from "@/lib/i18n/provider";

/**
 * Marks a clause that a motion is currently trying to change.
 *
 * The rulebook has to say this out loud. Someone reading a rule the week it is
 * being voted on should not have to visit the motions list to find that out —
 * and equally, the proposed wording must never be mistaken for the rule. Hence
 * the framing: the current text stays the rule, and this is what *would*
 * happen, with the date it could happen on.
 */
export function PendingAmendmentNotice({
  amendment,
  currentText,
  showDiff = false,
}: {
  amendment: PendingAmendment;
  currentText: string;
  showDiff?: boolean;
}) {
  const t = useT();
  const isRepeal = amendment.kind === "repeal";

  return (
    <div className="rounded-xl border border-dashed border-primary/50 bg-accent/30 p-4">
      <p className="flex items-center gap-2 text-sm font-medium text-primary">
        <CircleDot className="size-4 shrink-0" aria-hidden />
        {isRepeal ? t.bylaws.pending.repealTitle : t.bylaws.pending.amendTitle}
      </p>

      <p className="mt-1.5 text-sm text-muted-foreground text-pretty">
        {t.bylaws.pending.body}
      </p>

      {showDiff ? (
        <Card padding="sm" className="mt-3 rounded-lg">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {isRepeal ? t.bylaws.pending.wouldBeRemoved : t.bylaws.pending.wouldBecome}
          </h3>
          <div className="mt-2">
            {isRepeal ? (
              <p className="font-doc text-sm leading-relaxed text-pretty line-through decoration-1">
                {currentText}
              </p>
            ) : (
              <InlineDiff
                before={currentText}
                after={amendment.proposedText}
                side="after"
              />
            )}
          </div>
        </Card>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-xs text-muted-foreground">
          {fill(t.bylaws.pending.takesEffect, {
            date: formatDate(amendment.effectiveAt, t),
          })}
        </span>
        <Button
          variant="outline"
          size="sm"
          render={<Link href={routes.motion(amendment.motionId)} />}
        >
          {t.bylaws.pending.openMotion}
        </Button>
      </div>
    </div>
  );
}
