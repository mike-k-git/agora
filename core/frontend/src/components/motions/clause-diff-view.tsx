import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Section } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import type { ClauseDiff } from "@/lib/api/types";
import { routes } from "@/lib/routes";
import { fill, t } from "@/lib/i18n";

/** Side-by-side on desktop, stacked on mobile with an arrow between blocks. */
export function ClauseDiffView({ diff }: { diff: ClauseDiff }) {
  return (
    <Section
      title={fill(t.motions.detail.proposedChange, { clause: diff.clauseNumber })}
      action={
        <Button
          variant="link"
          size="sm"
          render={<Link href={routes.bylawClause(diff.clauseId)} />}
        >
          {t.common.viewAll}
        </Button>
      }
    >
      <div className="grid items-stretch gap-3 sm:grid-cols-[1fr_auto_1fr]">
        <article className="rounded-xl border border-border bg-card p-4">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {t.motions.detail.currentWording}
          </h3>
          <p className="mt-2 font-doc text-sm leading-relaxed text-pretty">
            {diff.currentText}
          </p>
        </article>

        <div className="flex items-center justify-center" aria-hidden>
          <ArrowRight className="size-4 rotate-90 text-muted-foreground sm:rotate-0" />
        </div>

        <article className="rounded-xl border border-primary/40 bg-accent/40 p-4">
          <h3 className="text-xs font-medium tracking-wide text-primary uppercase">
            {t.motions.detail.proposedWording}
          </h3>
          <p className="mt-2 font-doc text-sm leading-relaxed text-pretty">
            {diff.proposedText}
          </p>
        </article>
      </div>
    </Section>
  );
}
