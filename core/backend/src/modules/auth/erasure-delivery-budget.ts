import { USER_LIFECYCLE_TRANSACTION_OPTIONS } from "./user-lifecycle";

// Client deadline, not a provider latency guarantee: #94 lock_timeout applies
// separately to every acquisition, and the roster has no fixed size bound.
export const DEFAULT_ERASURE_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_ERASURE_LEASE_SECONDS = 120;

export function erasureDispatchBudgetSeconds(requestTimeoutMs: number): number {
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 30_000) {
    throw new Error("Erasure HTTP timeout must be between 1 and 30000 milliseconds");
  }
  return Math.ceil((requestTimeoutMs + USER_LIFECYCLE_TRANSACTION_OPTIONS.maxWait +
    USER_LIFECYCLE_TRANSACTION_OPTIONS.timeout + 5_000) / 1_000);
}
