"use client";

import { useSyncExternalStore } from "react";

import { formatDateTime, formatRelative } from "@/lib/format";
import { useT } from "@/lib/i18n/provider";

const emptySubscribe = () => () => {};

/**
 * Renders the absolute timestamp on the server and switches to a relative
 * phrase once hydrated. Computing "in 3 days" during SSR would disagree with
 * the client clock and trip a hydration mismatch.
 */
export function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const t = useT();
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  return (
    <time dateTime={iso} title={formatDateTime(iso, t)} className={className}>
      {hydrated ? formatRelative(iso, t) : formatDateTime(iso, t)}
    </time>
  );
}
