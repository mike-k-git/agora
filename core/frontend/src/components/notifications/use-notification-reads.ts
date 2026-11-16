"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/context/auth-context";
import { api, queryKeys } from "@/lib/api/client";
import {
  createReadQueue,
  inBatches,
  outcomeOf,
  type ReadQueue,
  type SendOutcome,
} from "@/lib/notifications/read-queue";

const NOTHING: ReadonlySet<string> = new Set();
const queues = new Map<string, ReadQueue>();

async function send(ids: string[], keepalive: boolean): Promise<SendOutcome> {
  try {
    const response = await fetch("/api/notifications", {
      method: "POST",
      keepalive,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notificationIds: ids }),
    });
    return outcomeOf(response.status);
  } catch {
    return "failed";
  }
}

/** One queue per account in this browser, made on first use and kept for the tab. */
function queueFor(userId: string): ReadQueue | null {
  if (typeof window === "undefined") return null;
  let queue = queues.get(userId);
  if (queue) return queue;

  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Storage switched off: the queue lives for this page only.
  }
  queue = createReadQueue({ storage, key: `agora.notification-reads:${userId}`, send });
  queues.set(userId, queue);

  const leaving = () => void queue.flush(true);
  window.addEventListener("pagehide", leaving);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leaving();
  });
  // Left over from the last visit.
  void queue.flush();
  return queue;
}

/**
 * Which notices this browser has opened and Core has not confirmed yet, and the
 * two ways to mark them: opening one (queued) and "mark all" (sent at once).
 */
export function useNotificationReads() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const queue = queueFor(session.userId);

  const pending = useSyncExternalStore(
    (listener) => queue?.subscribe(listener) ?? (() => {}),
    () => queue?.pending() ?? NOTHING,
    () => NOTHING,
  );

  useEffect(
    () =>
      queue?.onOutcome(() =>
        queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
      ),
    [queue, queryClient],
  );

  return {
    pending,
    open: (id: string) => queue?.add(id),
    async markAll(ids: readonly string[]) {
      try {
        for (const batch of inBatches(ids)) await api.markNotificationsRead(batch);
        queue?.forget(ids);
      } finally {
        await queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      }
    },
  };
}
