import type { Metadata } from "next";
import { t } from "@/lib/i18n";
import { ReceiptCheck } from "@/components/receipt/receipt-check";
export const metadata: Metadata = { title: t.receiptCheck.title };

export default function VerifyPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6">
      <h1 className="font-heading text-3xl font-semibold tracking-tight">{t.receiptCheck.title}</h1>
      <p className="mt-3 text-muted-foreground">{t.receiptCheck.intro}</p>
      <ReceiptCheck />
      <details className="mt-10">
        <summary className="mt-6 font-heading text-base font-semibold">
          {t.receiptCheck.howItWorks.title}
        </summary>
        <p className="mt-4 text-xs text-muted-foreground">{t.receiptCheck.howItWorks.one}</p>
        <p className="mt-4 text-xs text-muted-foreground">{t.receiptCheck.howItWorks.two}</p>
        <p className="mt-4 text-xs text-muted-foreground">{t.receiptCheck.howItWorks.three}</p>
      </details>
    </main>
  );
}
