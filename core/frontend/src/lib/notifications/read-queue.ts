import { NOTIFICATION_READ_BATCH } from "@/lib/api/types";

/** How long an opened notice waits for others before its batch goes out. */
export const READ_QUEUE_DELAY_MS = 10_000;

/**
 * What one `POST /api/notifications` came back as.
 * `rejected`: Core refused the batch as a whole (404, or ids it cannot read), and
 * sending it again would be refused again. `failed`: nothing settled, try later.
 */
export type SendOutcome = "ok" | "rejected" | "failed";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

export type ReadQueueDeps = {
  /** Where the queue survives a reload; null where there is none. */
  storage: Storage | null;
  /** Per account, so one person's opened notices never go out under another. */
  key: string;
  send: (ids: string[], keepalive: boolean) => Promise<SendOutcome>;
  delayMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

export type ReadQueue = ReturnType<typeof createReadQueue>;

/**
 * Notices opened and not yet confirmed read by Core (#345, task 16).
 *
 * Opening one shows it read at once, and its id waits here. The ids go out
 * together, at most 50 to a request as Core takes them: ten seconds after the
 * last one, at once when 50 are waiting, when the page is hidden (with
 * `keepalive`, so leaving does not lose them), and on the next load if some were
 * left. A refused batch is dropped and the list read again: Core changed
 * nothing for those ids, so its list is the truth. Ids that were not in that
 * batch stay queued.
 */
export function createReadQueue(deps: ReadQueueDeps) {
  const delayMs = deps.delayMs ?? READ_QUEUE_DELAY_MS;
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as number));

  let ids = load();
  let snapshot: ReadonlySet<string> = new Set(ids);
  let timer: unknown = null;
  let sending = false;
  const listeners = new Set<() => void>();
  const outcomeListeners = new Set<(outcome: SendOutcome) => void>();

  function load(): string[] {
    try {
      const parsed: unknown = JSON.parse(deps.storage?.getItem(deps.key) ?? "[]");
      return Array.isArray(parsed)
        ? [...new Set(parsed.filter((id): id is string => typeof id === "string" && id !== ""))]
        : [];
    } catch {
      return [];
    }
  }

  function changed() {
    try {
      if (ids.length === 0) deps.storage?.removeItem(deps.key);
      else deps.storage?.setItem(deps.key, JSON.stringify(ids));
    } catch {
      // Storage full or refused: the queue still works for this page.
    }
    snapshot = new Set(ids);
    for (const listener of listeners) listener();
  }

  function schedule() {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void flush();
    }, delayMs);
  }

  async function flush(keepalive = false): Promise<void> {
    if (sending || ids.length === 0) return;
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    sending = true;
    let rejected = false;
    let failed = false;
    try {
      while (ids.length > 0 && !failed) {
        const batch = ids.slice(0, NOTIFICATION_READ_BATCH);
        const result = await deps.send(batch, keepalive).catch((): SendOutcome => "failed");
        if (result === "failed") {
          failed = true;
        } else {
          // Core's 404 refuses only the ids in that request. Ids queued while it
          // was out were never sent, so they stay and go out next.
          ids = ids.filter((id) => !batch.includes(id));
          if (result === "rejected") rejected = true;
          changed();
        }
      }
    } finally {
      sending = false;
    }
    const outcome: SendOutcome = failed ? "failed" : rejected ? "rejected" : "ok";
    for (const listener of outcomeListeners) listener(outcome);
  }

  return {
    pending: (): ReadonlySet<string> => snapshot,

    add(id: string) {
      if (ids.includes(id)) return;
      ids = [...ids, id];
      changed();
      if (ids.length >= NOTIFICATION_READ_BATCH) void flush();
      else schedule();
    },

    /** Ids that were marked read another way, so they need not go out again. */
    forget(done: readonly string[]) {
      const before = ids.length;
      ids = ids.filter((id) => !done.includes(id));
      if (ids.length !== before) changed();
    },

    flush,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    onOutcome(listener: (outcome: SendOutcome) => void) {
      outcomeListeners.add(listener);
      return () => void outcomeListeners.delete(listener);
    },
  };
}

/** Splits ids into Core-sized batches, for "mark all read". */
export function inBatches(ids: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < ids.length; start += NOTIFICATION_READ_BATCH) {
    batches.push(ids.slice(start, start + NOTIFICATION_READ_BATCH));
  }
  return batches;
}

/** How a `POST /api/notifications` status reads to the queue. */
export function outcomeOf(status: number): SendOutcome {
  if (status >= 200 && status < 300) return "ok";
  // Core's 404 and 400 refuse the batch as a whole; the same ids would be refused again.
  if (status === 404 || status === 400 || status === 422) return "rejected";
  return "failed";
}
