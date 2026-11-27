import { z } from "zod";

import { ballotChoiceSchema, ballotIdSchema, type BallotChoice } from "@/lib/schemas/ballot";

/**
 * The ballots this browser saw confirmed, so an open motion can still say how a unit
 * voted after a reload.
 *
 * Core cannot be asked: no read returns a viewer's own ballot. Until one does, the
 * only record is the confirmation the browser got when it voted, kept here. So it is
 * true of this device only: a vote cast on a phone is unknown to the laptop, and the
 * panel says so. Signing out clears every entry, because on a shared computer the
 * next person must not see how the last one voted.
 *
 * Keyed by account and motion, so a second account in the same browser sees nothing
 * of the first. The storage is passed in, so tests need no browser, and every access
 * is guarded: a private window or blocked site data throws, and then there is simply
 * nothing remembered.
 */

export type RememberedBallot = { choice: BallotChoice; leafHash: string; at: string };

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "agora:ballots:v1:";

const entrySchema = z
  .object({
    choice: ballotChoiceSchema,
    leafHash: z.string().regex(/^[0-9a-f]{64}$/),
    at: z.iso.datetime(),
  })
  .strict();

const recordSchema = z.record(ballotIdSchema, entrySchema);

function keyOf(userId: string, motionId: string): string {
  return `${PREFIX}${userId.toLowerCase()}:${motionId.toLowerCase()}`;
}

/** The stored text of one motion's ballots, or null. Stable between writes, so React can compare it. */
export function readBallotsRaw(storage: Storage | null, userId: string, motionId: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(keyOf(userId, motionId));
  } catch {
    return null;
  }
}

/** The remembered ballots in a stored text, by unit. Empty when none, or unreadable. */
export function parseBallots(raw: string | null): Record<string, RememberedBallot> {
  if (raw === null) return {};
  try {
    const parsed = recordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** The remembered ballots of one motion, by unit. Empty when none, or unreadable. */
export function readBallots(
  storage: Storage | null,
  userId: string,
  motionId: string,
): Record<string, RememberedBallot> {
  return parseBallots(readBallotsRaw(storage, userId, motionId));
}

/** Fired in this tab after every write; other tabs get the browser's own `storage` event. */
const CHANGED = "agora:ballots-changed";

/** For `useSyncExternalStore`: calls `notify` whenever a remembered ballot changes. */
export function subscribeBallots(notify: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CHANGED, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(CHANGED, notify);
    window.removeEventListener("storage", notify);
  };
}

function changed(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGED));
}

function write(
  storage: Storage | null,
  userId: string,
  motionId: string,
  ballots: Record<string, RememberedBallot>,
): void {
  if (!storage) return;
  try {
    const key = keyOf(userId, motionId);
    if (Object.keys(ballots).length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(ballots));
    changed();
  } catch {
    // Full or blocked: the panel then forgets after a reload, as it did before.
  }
}

/** Remembers a confirmed ballot, replacing the unit's earlier one. */
export function rememberBallot(
  storage: Storage | null,
  userId: string,
  motionId: string,
  unitId: string,
  ballot: RememberedBallot,
): void {
  const ballots = readBallots(storage, userId, motionId);
  write(storage, userId, motionId, { ...ballots, [unitId.toLowerCase()]: ballot });
}

/** Forgets a unit's ballot, after it was withdrawn. */
export function forgetBallot(
  storage: Storage | null,
  userId: string,
  motionId: string,
  unitId: string,
): void {
  const { [unitId.toLowerCase()]: _withdrawn, ...rest } = readBallots(storage, userId, motionId);
  write(storage, userId, motionId, rest);
}

/** Forgets every remembered ballot of every account, on sign-out. */
export function forgetAllBallots(storage: Storage | null): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
    changed();
  } catch {
    // Nothing more can be done from here.
  }
}

/** The browser's storage, or null where it is missing or refused. */
export function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
