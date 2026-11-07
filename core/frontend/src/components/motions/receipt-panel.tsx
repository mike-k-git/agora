"use client";

import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import { useT } from "@/lib/i18n/provider";
import { receiptFileName, receiptRows, receiptText } from "@/lib/receipt/buttons";
import { checkReceipt, type Verdict } from "@/lib/receipt/verify";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { VerdictView } from "@/components/receipt/verdict-view";
import { fill } from "@/lib/i18n";

export function ReceiptPanel({ motionId, orgId }: { motionId: string; orgId: string }) {
  const t = useT();
  const { scope } = useAuth();
  const { data } = useQuery({
    queryKey: queryKeys.receiptUnits(motionId),
    queryFn: () => api.getReceiptUnits(motionId),
    retry: false,
  });
  const [busy, setBusy] = useState<{ unitId: string; action: "download" | "verify" } | null>(null);
  const [shown, setShown] = useState<{
    unitId: string;
    verdict?: Verdict;
    message?: string;
  } | null>(null);

  const rows = receiptRows(data?.unitIds ?? [], scope, orgId);
  if (rows.length === 0) return null;

  function failureMessage(error: unknown): string {
    return error instanceof Error ? error.message : t.results.failure.receiptUnavailable;
  }

  async function read(unitId: string) {
    return receiptText(await api.getReceipt(motionId, unitId));
  }

  async function onDownload(unitId: string) {
    setBusy({ unitId, action: "download" });
    setShown(null);
    try {
      const text = await read(unitId);
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = receiptFileName(motionId, unitId);
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setShown({ unitId, message: failureMessage(error) });
    } finally {
      setBusy(null);
    }
  }

  async function onVerify(unitId: string) {
    setBusy({ unitId, action: "verify" });
    setShown(null);
    try {
      let text: string;
      try {
        text = await read(unitId);
      } catch (error) {
        setShown({ unitId, message: failureMessage(error) });
        return;
      }
      try {
        setShown({ unitId, verdict: await checkReceipt(text) });
      } catch {
        setShown({ unitId, verdict: { kind: "unreachable" } });
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="receipt-title" className="mt-5 border-t border-border pt-4">
      <h3 id="receipt-title" className="font-heading text-sm font-semibold">
        {t.results.receipt.title}
      </h3>
      <ul className="mt-3 flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.unitId}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">{fill(t.ballots.unitOption, { unit: row.label })}</span>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  loading={busy?.unitId === row.unitId && busy.action === "download"}
                  onClick={() => onDownload(row.unitId)}
                >
                  {t.results.receipt.download}
                </Button>
                <Button
                  size="sm"
                  disabled={busy !== null}
                  loading={busy?.unitId === row.unitId && busy.action === "verify"}
                  onClick={() => onVerify(row.unitId)}
                >
                  {t.results.receipt.verify}
                </Button>
              </div>
            </div>
            {shown?.unitId === row.unitId && shown.message && (
              <p role="alert" className="mt-2 text-sm text-destructive text-pretty">
                {shown.message}
              </p>
            )}
            <div className="mt-2" aria-live="polite">
              {shown?.unitId === row.unitId && shown.verdict && (
                <VerdictView verdict={shown.verdict} />
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
