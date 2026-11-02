"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { refreshAccess } from "@/lib/auth/client-actions";

/**
 * Lets an approval reach someone waiting on the welcome page.
 *
 * `SessionRefresh` does this inside the app, but it clears a query cache and
 * this page sits outside `Providers`, so there is none to clear. The moments are
 * the same two: opening the page, and coming back to the tab. Once the session
 * holds a building, the refresh re-renders the page and its guard redirects.
 */
export function WelcomeAccessRefresh() {
  const router = useRouter();

  useEffect(() => {
    async function run() {
      const result = await refreshAccess();
      if (result.changed) router.refresh();
    }

    function onVisible() {
      if (document.visibilityState === "visible") void run();
    }

    void run();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [router]);

  return null;
}
