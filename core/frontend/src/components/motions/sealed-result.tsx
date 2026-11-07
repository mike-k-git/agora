"use client";

import { api, queryKeys } from "@/lib/api/client";
import type { MotionStatus } from "@/lib/api/types";
import { useT } from "@/lib/i18n/provider";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingState } from "@/components/states";
import { resultRows, resultState } from "@/lib/motion-result-view";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ReceiptPanel } from "@/components/motions/receipt-panel";

export function SealedResult({
  motionId,
  orgId,
  status,
}: {
  motionId: string;
  orgId: string;
  status: MotionStatus;
}) {
  const t = useT();
  const { data, error, isPending } = useQuery({
    queryKey: queryKeys.motionResult(motionId, status),
    queryFn: () => api.getMotionResult(motionId),
    retry: false,
  });
  if (isPending) return <LoadingState rows={2} />;
  if (error && resultState(error) === "state")
    return (
      <Card render={<p />} className="text-sm text-muted-foreground text-pretty">
        {error.message}
      </Card>
    );
  if (error) return <ErrorState error={error} />;
  return (
    <Card padding="lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading text-sm font-semibold">{t.motions.detail.results}</h2>
        <div className="flex gap-2">
          <Badge>{t.results.outcome[data.outcome]}</Badge>
          <Badge variant={data.quorumMet ? "secondary" : "destructive"}>
            {data.quorumMet ? t.motions.detail.quorumMet : t.motions.detail.quorumNotMet}
          </Badge>
        </div>
      </div>
      <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
        {resultRows(data).map((row) => (
          <div key={row.key}>
            <dt className="text-xs text-muted-foreground">{t.results.rows[row.key]}</dt>
            <dd className="mt-0.5 tabular-nums">{row.value}</dd>
          </div>
        ))}
      </dl>
      <ReceiptPanel motionId={motionId} orgId={orgId} />
    </Card>
  );
}
