"use client";

import { CheckCircle2, XCircle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { MotionDecision } from "@/lib/api/types";
import { formatDateTime, percentage } from "@/lib/format";
import { fill } from "@/lib/i18n";
import { useT } from "@/lib/i18n/provider";

const TALLY_BAR_CLASS = {
  yes: "bg-primary",
  no: "bg-destructive",
  abstain: "bg-muted-foreground/40",
} as const;

function TallyRow({
  label,
  weight,
  total,
  tone,
}: {
  label: string;
  weight: number;
  total: number;
  tone: keyof typeof TALLY_BAR_CLASS;
}) {
  const t = useT();
  // Weights are quotas, but a quota out of context says nothing. What decides
  // the vote is the share, so the share is what the screen shows.
  const share = percentage(weight, total);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {fill(t.units.weightShare, { value: share })}
        </span>
      </div>
      <div
        className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={`${label}: ${share}%`}
      >
        <div
          className={`h-full rounded-full ${TALLY_BAR_CLASS[tone]}`}
          style={{ width: `${share}%` }}
        />
      </div>
    </div>
  );
}

export function MotionResult({ decision }: { decision: MotionDecision }) {
  const t = useT();
  const { participatedWeight, totalEligibleWeight } = decision;

  return (
    <Card padding="lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-sm font-semibold">{t.motions.detail.results}</h2>
        <Badge
          variant={decision.quorumMet ? "secondary" : "destructive"}
          className="gap-1.5"
        >
          {decision.quorumMet ? (
            <CheckCircle2 aria-hidden />
          ) : (
            <XCircle aria-hidden />
          )}
          {decision.quorumMet
            ? t.motions.detail.quorumMet
            : t.motions.detail.quorumNotMet}
        </Badge>
      </div>

      <div className="mt-4 flex flex-col gap-3">
        <TallyRow
          label={t.motions.detail.yesWeight}
          weight={decision.yesWeight}
          total={participatedWeight}
          tone="yes"
        />
        <TallyRow
          label={t.motions.detail.noWeight}
          weight={decision.noWeight}
          total={participatedWeight}
          tone="no"
        />
        <TallyRow
          label={t.motions.detail.abstainWeight}
          weight={decision.abstainWeight}
          total={participatedWeight}
          tone="abstain"
        />
      </div>

      <dl className="mt-5 grid gap-3 border-t border-border pt-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">
            {t.motions.detail.participation}
          </dt>
          <dd className="mt-0.5 tabular-nums">
            {fill(t.motions.detail.participationValue, {
              participated: percentage(participatedWeight, totalEligibleWeight),
            })}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t.motions.detail.sealedAt}</dt>
          <dd className="mt-0.5">{formatDateTime(decision.sealedAt, t)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t.motions.detail.anchoredTx}</dt>
          <dd className="mt-0.5 font-mono text-xs">
            {decision.anchoredTx ?? t.common.notAvailable}
          </dd>
        </div>
      </dl>
    </Card>
  );
}
