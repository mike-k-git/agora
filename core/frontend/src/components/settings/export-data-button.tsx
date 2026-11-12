"use client";

import { useRef, useState } from "react";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { useT } from "@/lib/i18n/provider";

/** The name Core gives the file. */
const FILE_NAME = "agora-account-export.json";

/**
 * Downloads the account's own data as the JSON file Core prepares (GDPR, #124).
 *
 * The file is saved from memory and the address dropped right after, so the
 * data never sits behind a URL. The confirmation email is Core's to send, so
 * against the demo store, which sends none, `mentionsEmail` is off. A prop, not
 * the auth context: the welcome page renders this outside it.
 */
export function ExportDataButton({ mentionsEmail }: { mentionsEmail: boolean }) {
  const t = useT();
  const [state, setState] = useState<
    { kind: "idle" } | { kind: "working" } | { kind: "done" } | { kind: "failed"; message: string }
  >({ kind: "idle" });
  /** The button turns off only after a render, so a double click gets here twice. */
  const exporting = useRef(false);

  async function onExport() {
    if (exporting.current) return;
    exporting.current = true;
    setState({ kind: "working" });

    try {
      const file = await api.exportAccount();
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = FILE_NAME;
      link.click();
      URL.revokeObjectURL(url);
      setState({ kind: "done" });
    } catch (error) {
      setState({
        kind: "failed",
        message: error instanceof Error && error.message ? error.message : t.settings.exportFailed,
      });
    } finally {
      exporting.current = false;
    }
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="outline" size="sm" loading={state.kind === "working"} onClick={onExport}>
        <Download aria-hidden />
        {t.settings.exportButton}
      </Button>
      <p aria-live="polite" className="text-sm text-muted-foreground text-pretty empty:hidden">
        {state.kind === "done"
          ? mentionsEmail
            ? `${t.settings.exportDone} ${t.settings.exportEmail}`
            : t.settings.exportDone
          : null}
      </p>
      {state.kind === "failed" ? (
        <p role="alert" className="text-sm text-destructive text-pretty">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
