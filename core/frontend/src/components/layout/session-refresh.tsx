"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";

import { refreshAccess } from "@/lib/auth/client-actions";

/**
 * How long a reading of the account's access is trusted before another is
 * worth making.
 *
 * Short enough that coming back to the tab shows what changed, long enough that
 * clicking between pages does not ask again. It bounds the cost: at most one
 * `GET /auth/me` per window per interval, however much the viewer navigates.
 */
const MAX_AGE_MS = 30_000;

/**
 * Keeps the session in step with what the backend now says.
 *
 * Rights are granted per building and change while somebody is signed in — an
 * administrator adds them to a unit, or ends a tenure. The cookie was written
 * at sign-in and reloading the page re-renders from that same cookie, so until
 * now the only cure was signing out and back in.
 *
 * Two moments are worth re-reading at, and they are the two a person already
 * expects to work: opening the app, and returning to the tab after doing
 * something elsewhere. Nothing polls in between — a timer would ask hundreds of
 * times to catch a change that happens twice a month.
 *
 * The query cache is cleared alongside when the scope changed, because a change
 * to memberships changes which buildings every cached answer was scoped to. A
 * new name alone only marks the cache stale: clearing it would unmount every
 * screen that is loading from it, and with it a form's "saved" message (#400).
 */
export function SessionRefresh() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const lastRun = useRef(0);
  const running = useRef(false);

  const run = useCallback(async () => {
    if (running.current || Date.now() - lastRun.current < MAX_AGE_MS) return;

    running.current = true;
    try {
      const result = await refreshAccess();
      lastRun.current = Date.now();
      if (result.changed) {
        if (result.scopeChanged) queryClient.clear();
        else void queryClient.invalidateQueries();
        router.refresh();
      }
    } finally {
      running.current = false;
    }
  }, [queryClient, router]);

  useEffect(() => {
    void run();

    // `visibilitychange` rather than `focus`: returning to the tab is the
    // signal, and a click into a devtools pane is not.
    function onVisible() {
      if (document.visibilityState === "visible") void run();
    }

    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [run]);

  return null;
}
