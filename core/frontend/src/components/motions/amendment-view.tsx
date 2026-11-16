"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { InlineDiff } from "@/components/motions/inline-diff";
import { Section } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import type { MotionAmendment } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

function Panel({
  label,
  tone,
  children,
}: {
  label: string;
  tone: "current" | "proposed" | "removed";
  children: React.ReactNode;
}) {
  const surface =
    tone === "proposed"
      ? "border-primary/40 bg-accent/40"
      : tone === "removed"
        ? "border-destructive/30 bg-destructive/5"
        : "border-border bg-card";

  const heading =
    tone === "proposed"
      ? "text-primary"
      : tone === "removed"
        ? "text-destructive"
        : "text-muted-foreground";

  return (
    <article className={`rounded-xl border p-4 ${surface}`}>
      <h3
        className={`text-xs font-medium tracking-wide uppercase ${heading}`}
      >
        {label}
      </h3>
      <div className="mt-2">{children}</div>
    </article>
  );
}

/**
 * What this motion would do to the rulebook, in the words themselves.
 *
 * An amendment is shown as two panels with the differences marked inside each,
 * so a voter can see not just that the clause changes but exactly where. A
 * repeal and a new clause have only one side worth reading, and get one panel.
 */
export function AmendmentView({ amendment }: { amendment: MotionAmendment }) {
  const t = useT();
  if (amendment.kind === "new") {
    return (
      <Section
        title={fill(t.motions.detail.proposedNewClause, {
          clause: amendment.clauseNumber,
        })}
      >
        <Panel label={t.motions.detail.newClauseWording} tone="proposed">
          <p className="font-doc text-sm leading-relaxed text-pretty">
            {amendment.proposedText}
          </p>
        </Panel>
      </Section>
    );
  }

  const viewClause = (
    <Button
      variant="link"
      size="sm"
      render={<Link href={routes.bylawClause(amendment.clauseId)} />}
    >
      {t.common.viewAll}
    </Button>
  );

  if (amendment.kind === "repeal") {
    return (
      <Section
        title={fill(t.motions.detail.proposedRepeal, {
          clause: amendment.clauseNumber,
        })}
        action={viewClause}
      >
        <Panel label={t.motions.detail.repealWording} tone="removed">
          <p className="font-doc text-sm leading-relaxed text-pretty line-through decoration-1">
            {amendment.currentText}
          </p>
        </Panel>
      </Section>
    );
  }

  return (
    <Section
      title={fill(t.motions.detail.proposedChange, {
        clause: amendment.clauseNumber,
      })}
      action={viewClause}
    >
      {/* Side by side on desktop, stacked on mobile with an arrow between. */}
      <div className="grid items-stretch gap-3 sm:grid-cols-[1fr_auto_1fr]">
        <Panel label={t.motions.detail.currentWording} tone="current">
          <InlineDiff
            before={amendment.currentText}
            after={amendment.proposedText}
            side="before"
          />
        </Panel>

        <div className="flex items-center justify-center" aria-hidden>
          <ArrowRight className="size-4 rotate-90 text-muted-foreground sm:rotate-0" />
        </div>

        <Panel label={t.motions.detail.proposedWording} tone="proposed">
          <InlineDiff
            before={amendment.currentText}
            after={amendment.proposedText}
            side="after"
          />
        </Panel>
      </div>
    </Section>
  );
}
