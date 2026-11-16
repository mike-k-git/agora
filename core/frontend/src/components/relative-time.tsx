"use client";

import { useCallback, useSyncExternalStore } from "react";

import { formatDateTime, formatRelative } from "@/lib/format";
import { useT } from "@/lib/i18n/provider";

const emptySubscribe = () => () => {};

/**
 * False on the server and during hydration, true after. What depends on the browser's
 * clock or time zone waits for it: the server's would disagree and trip a mismatch.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

/** The server renders in UTC, and says so, until the browser can use its own zone. */
const SERVER_TIME_ZONE = "UTC";

/** Date and time, in the viewer's time zone once hydrated. */
export function DateTime({ iso, className }: { iso: string; className?: string }) {
  const t = useT();
  const hydrated = useHydrated();

  return (
    <time dateTime={iso} className={className}>
      {formatDateTime(iso, t, hydrated ? undefined : SERVER_TIME_ZONE)}
    </time>
  );
}

/**
 * Renders the absolute timestamp on the server and switches to a relative
 * phrase once hydrated. Computing "in 3 days" during SSR would disagree with
 * the client clock and trip a hydration mismatch.
 */
export function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const t = useT();
  const hydrated = useHydrated();
  const absolute = formatDateTime(iso, t, hydrated ? undefined : SERVER_TIME_ZONE);

  return (
    <time dateTime={iso} title={absolute} className={className}>
      {hydrated ? formatRelative(iso, t) : absolute}
    </time>
  );
}

/** `setTimeout` takes a signed 32-bit delay; a longer one fires at once. */
const LONGEST_TIMEOUT_MS = 2_147_483_647;

/**
 * Whether `iso` has passed, switching on its own at that moment.
 *
 * False on the server and during hydration, so the server's clock never decides what
 * the browser shows.
 */
export function useHasPassed(iso: string): boolean {
  const at = new Date(iso).getTime();
  const subscribe = useCallback(
    (notify: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        const wait = at - Date.now();
        if (wait <= 0) return notify();
        timer = setTimeout(arm, Math.min(wait, LONGEST_TIMEOUT_MS));
      };
      arm();
      return () => clearTimeout(timer);
    },
    [at],
  );
  return useSyncExternalStore(
    subscribe,
    () => Date.now() >= at,
    () => false,
  );
}
