"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";

import type { ActionResult } from "@/lib/auth/client-actions";

/**
 * Runs an action that changes what the session is scoped to — the building,
 * the unit or the panel — and puts the app back in a consistent state
 * afterwards.
 *
 * The cache clear is the part that matters. Every cached query was fetched
 * under the previous scope: another building's motions, or the same building
 * seen with different rights. Keeping any of it would render the old data under
 * the new heading, which is the most misleading failure this app can have.
 * `router.refresh()` then re-runs the server layout so the new cookie reaches
 * the tree.
 */
export function useScopeSwitch() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<ActionResult>): Promise<void> {
    if (pending) return;

    setPending(true);
    setError(null);
    const result = await action();

    if (!result.ok) {
      setError(result.message);
      setPending(false);
      return;
    }

    queryClient.clear();
    router.refresh();
    setPending(false);
  }

  return { pending, error, run };
}
