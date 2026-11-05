"use client";

import type { LucideIcon } from "lucide-react";
import { CircleCheck, CircleX, CircleOff, CircleDashed, ExternalLink } from "lucide-react";
import type { Summary, Verdict } from "@/lib/receipt/verify";
import { stepsOf, type StepState } from "@/lib/receipt/steps";
import { fill } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Dictionary } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const bannerFor = (t: Dictionary): Record<Verdict["kind"], { icon: LucideIcon; title: string; className: string }> => ({
  counted: { icon: CircleCheck, title: t.receiptCheck.counted, className: "text-primary" },
  not_counted: { icon: CircleX, title: t.receiptCheck.notCounted, className: "text-destructive" },
  unknown_deployment: {
    icon: CircleOff,
    title: t.receiptCheck.unableToVerify,
    className: "text-warning",
  },
  unsupported_version: {
    icon: CircleOff,
    title: t.receiptCheck.unableToVerify,
    className: "text-warning",
  },
  unreachable: { icon: CircleOff, title: t.receiptCheck.unableToVerify, className: "text-warning" },
});

const reasonFor = (t: Dictionary): Record<Verdict["kind"], string> => ({
  counted: t.receiptCheck.countedBody,
  not_counted: t.receiptCheck.notCountedBody,
  unknown_deployment: t.receiptCheck.unknownDeployment,
  unsupported_version: t.receiptCheck.unsupportedVersion,
  unreachable: t.receiptCheck.unreachable,
});

const STATE_ICON: Record<StepState, { icon: LucideIcon; className: string }> = {
  pass: { icon: CircleCheck, className: "text-primary" },
  fail: { icon: CircleX, className: "text-destructive" },
  not_run: { icon: CircleDashed, className: "text-muted-foreground" },
};

const outcomeLabel = (t: Dictionary): Record<Summary["outcome"], string> => ({
  passed: t.motions.statusClosedYes,
  failed: t.motions.statusClosedNo,
  no_quorum: t.motions.statusCancelledNoQuorum,
});

const choiceLabel = (t: Dictionary): Record<Summary["choice"], string> => ({
  yes: t.motions.detail.voteYes,
  no: t.motions.detail.voteNo,
});

export function VerdictView({ verdict }: { verdict: Verdict }) {
  const t = useT();
  const { icon: Icon, title, className } = bannerFor(t)[verdict.kind];
  const steps = stepsOf(verdict).filter((s) => s.step !== "file" || s.state === "fail");
  const reason =
    verdict.kind === "not_counted" && verdict.failed === "file"
      ? t.receiptCheck.notAReceipt
      : reasonFor(t)[verdict.kind];
  return (
    <section className="mt-8 rounded-xl border border-border bg-card p-5">
      <h2 className={cn("flex items-center gap-2 font-heading text-xl font-semibold", className)}>
        <Icon aria-hidden /> {title}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">{reason}</p>
      <ol className="mt-4 space-y-2">
        {steps.map((s) => {
          const { icon: StateIcon, className: stateClass } = STATE_ICON[s.state];
          return (
            <li key={s.step} className="flex items-center gap-2 text-sm">
              <StateIcon aria-hidden className={cn("size-4", stateClass)} />
              {t.receiptCheck.steps[s.step]} – {t.receiptCheck.state[s.state]}
            </li>
          );
        })}
      </ol>
      {verdict.kind === "counted" && (
        <>
          <h3 className="mt-6 font-heading text-base font-semibold border-t border-border pt-4">
            {t.receiptCheck.summaryLabel}
          </h3>
          <dl className="mt-3 grid gap-4 grid-cols-2 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">{t.receiptCheck.outcome}</dt>
              <dd className="mt-0.5 text-sm">{outcomeLabel(t)[verdict.summary.outcome]}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t.receiptCheck.choice}</dt>
              <dd className="mt-0.5 text-sm">{choiceLabel(t)[verdict.summary.choice]}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t.receiptCheck.weight}</dt>
              <dd className="mt-0.5 text-sm tabular-nums">{verdict.summary.weight}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t.receiptCheck.tallyYes}</dt>
              <dd className="mt-0.5 text-sm tabular-nums">{verdict.summary.tally_yes}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t.receiptCheck.tallyNo}</dt>
              <dd className="mt-0.5 text-sm tabular-nums">{verdict.summary.tally_no}</dd>
            </div>
          </dl>
          <p className="mt-4 text-xs text-muted-foreground wrap-anywhere">
            {fill(t.receiptCheck.checkedIds, {
              motion: verdict.summary.motion_id,
              unit: verdict.summary.unit_id,
            })}
          </p>
          <p className="mt-4 text-xs text-muted-foreground">{t.receiptCheck.indexLimit}</p>
          {verdict.txUrl !== null && (
            <a
              href={verdict.txUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
            >
              {t.receiptCheck.txLink} <ExternalLink aria-hidden className="size-4" />
            </a>
          )}
        </>
      )}
    </section>
  );
}
