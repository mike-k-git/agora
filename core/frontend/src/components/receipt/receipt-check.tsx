"use client";

import { checkReceipt, type Verdict } from "@/lib/receipt/verify";
import { type ChangeEvent, type SubmitEvent, useState } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { VerdictView } from "@/components/receipt/verdict-view";
import { useT } from "@/lib/i18n/provider";

export function ReceiptCheck() {
  const t = useT();
  const [text, setText] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [pending, setPending] = useState(false);

  function onText(value: string) {
    setText(value);
    setVerdict(null);
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    onText(await file.text());
    event.target.value = "";
  }

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setVerdict(null);
    try {
      setVerdict(await checkReceipt(text));
    } catch {
      setVerdict({ kind: "unreachable" });
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <form onSubmit={onSubmit} className="mt-8 space-y-4">
        <Label htmlFor="receipt-text">{t.receiptCheck.pasteLabel}</Label>
        <Textarea
          id="receipt-text"
          value={text}
          onChange={(e) => onText(e.target.value)}
          spellCheck={false}
          className="max-h-64 font-mono"
          disabled={pending}
        />
        <Label htmlFor="receipt-file">{t.receiptCheck.uploadLabel}</Label>
        <Input
          id="receipt-file"
          type="file"
          accept="application/json,.json"
          onChange={onFile}
          disabled={pending}
        />
        <Button type="submit" disabled={text.trim() === ""} loading={pending}>
          {pending ? t.receiptCheck.checking : t.receiptCheck.check}
        </Button>
      </form>
      <div aria-live="polite">{verdict !== null && <VerdictView verdict={verdict} />}</div>
    </>
  );
}
