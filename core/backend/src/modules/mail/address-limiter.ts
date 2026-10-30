import { createHash } from "node:crypto";

// Per-address mail budget: at most `limit` mails per address in any window of
// `windowSeconds`. Kept in this process's memory: it resets when Core restarts
// and is per instance (Core runs one). Keys are hashes, so the map holds no
// address. Same treatment for every address, with or without an account.
export interface AddressLimiter {
  take(normalizedAddress: string): { allowed: true } | { allowed: false; retryAfterSeconds: number };
}

export interface AddressLimiterOptions {
  limit: number;
  windowSeconds: number;
  // Addresses tracked at once. When full of addresses still inside their
  // window, new addresses are refused, not let through: dropping an entry to
  // make room would free an address that is over its limit.
  maxTrackedAddresses?: number;
  now?: () => number;
}

const SWEEP_EVERY_CALLS = 1_000;
const DEFAULT_MAX_TRACKED_ADDRESSES = 100_000;

export function createAddressLimiter(options: AddressLimiterOptions): AddressLimiter {
  const now = options.now ?? Date.now;
  const windowMs = options.windowSeconds * 1_000;
  const maxTracked = options.maxTrackedAddresses ?? DEFAULT_MAX_TRACKED_ADDRESSES;
  const sent = new Map<string, number[]>();
  let calls = 0;
  let lastSweep = now();

  function recent(key: string, at: number): number[] {
    const kept = (sent.get(key) ?? []).filter((time) => at - time < windowMs);
    if (kept.length === 0) sent.delete(key);
    else sent.set(key, kept);
    return kept;
  }

  return {
    take(normalizedAddress) {
      const at = now();
      calls += 1;
      if (calls % SWEEP_EVERY_CALLS === 0 || at - lastSweep >= windowMs) {
        for (const key of [...sent.keys()]) recent(key, at);
        lastSweep = at;
      }

      const key = createHash("sha256").update(normalizedAddress, "utf8").digest("hex");
      const times = recent(key, at);
      // Full: refuse without scanning the map on every call; the sweep above
      // frees the addresses whose window ended.
      if (times.length === 0 && sent.size >= maxTracked) {
        return { allowed: false, retryAfterSeconds: options.windowSeconds };
      }
      if (times.length >= options.limit) {
        const retryAfterMs = times[0] + windowMs - at;
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1_000)) };
      }

      sent.set(key, [...times, at]);
      return { allowed: true };
    },
  };
}
