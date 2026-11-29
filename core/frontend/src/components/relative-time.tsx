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

/** How often a relative phrase is worked out again. It speaks in minutes at the finest. */
const CLOCK_TICK_MS = 30_000;

/**
 * One clock for every relative phrase on the page, so two of them never disagree.
 * Without it each phrase read `Date.now()` when its component happened to render,
 * and a part of the page that rendered more often ran ahead of one that did not.
 */
let clockNow = 0;
let clockTimer: ReturnType<typeof setInterval> | undefined;
const clockListeners = new Set<() => void>();

function subscribeClock(notify: () => void): () => void {
  clockListeners.add(notify);
  if (clockTimer === undefined) {
    // Nobody was listening, so the last reading may be old.
    clockNow = Date.now();
    clockTimer = setInterval(() => {
      clockNow = Date.now();
      for (const listener of clockListeners) listener();
    }, CLOCK_TICK_MS);
  }
  return () => {
    clockListeners.delete(notify);
    if (clockListeners.size === 0) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}

function clockSnapshot(): number {
  if (clockNow === 0) clockNow = Date.now();
  return clockNow;
}

/**
 * Renders the absolute timestamp on the server and switches to a relative
 * phrase once hydrated. Computing "in 3 days" during SSR would disagree with
 * the client clock and trip a hydration mismatch. After that it follows the
 * page's one clock, so it moves on by itself.
 */
export function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const t = useT();
  const hydrated = useHydrated();
  const now = useSyncExternalStore(subscribeClock, clockSnapshot, () => 0);
  const absolute = formatDateTime(iso, t, hydrated ? undefined : SERVER_TIME_ZONE);

  return (
    <time dateTime={iso} title={absolute} className={className}>
      {hydrated ? formatRelative(iso, t, now) : absolute}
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
