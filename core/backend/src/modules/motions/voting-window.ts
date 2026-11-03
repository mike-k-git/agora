export const MINIMUM_VOTING_WINDOW_MS = 30 * 60 * 1_000;

export function hasMinimumVotingWindow(opensAt: Date, closesAt: Date): boolean {
  return Number.isFinite(opensAt.getTime()) && Number.isFinite(closesAt.getTime()) &&
    closesAt.getTime() - opensAt.getTime() >= MINIMUM_VOTING_WINDOW_MS;
}

// For schema-validated UTC ISO inputs. Preserve existing accepted timestamp
// syntax; do not round a sub-minimum interval into success when Date truncates
// fractional seconds beyond milliseconds. At the exact millisecond boundary,
// compare the remaining decimal tails as strings (no floating-point conversion).
export function hasMinimumUtcVotingWindow(opensAt: string, closesAt: string): boolean {
  const difference = Date.parse(closesAt) - Date.parse(opensAt);
  if (!Number.isFinite(difference)) return false;
  if (difference !== MINIMUM_VOTING_WINDOW_MS) return difference > MINIMUM_VOTING_WINDOW_MS;
  const tail = (value: string) => (/\.(\d+)Z$/u.exec(value)?.[1] ?? "").slice(3);
  const openTail = tail(opensAt), closeTail = tail(closesAt);
  const length = Math.max(openTail.length, closeTail.length);
  return closeTail.padEnd(length, "0") >= openTail.padEnd(length, "0");
}
