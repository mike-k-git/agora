import { z } from "zod";

export const RECOVERY_REASON_CODES = [
  "configuration_repaired", "provider_recovered", "provider_restore", "legacy_erasure_repair",
] as const;

export interface RecoveryActor { uid: number; gid: number }
export interface RecoveryTarget { kind: "open" | "erasure"; jobId: string }
export const DEFAULT_RECOVERY_LIST_LIMIT = 50;
export const MAX_RECOVERY_LIST_LIMIT = 100;
export interface RecoveryListQuery {
  kind?: RecoveryTarget["kind"];
  status: "blocked" | "delivered" | "duplicate";
  limit: number;
  after?: RecoveryTarget;
}
export interface RecoveryListItem extends RecoveryTarget {
  status: RecoveryListQuery["status"];
  attemptCount: number;
  lastErrorCode: string | null;
}
export interface RecoveryListPage {
  items: RecoveryListItem[];
  nextCursor: RecoveryTarget | null;
}
export interface RecoveryRequest extends RecoveryTarget {
  action: "requeue" | "replay-erasure";
  requestId: string;
  expectedStatus: "blocked" | "delivered" | "duplicate";
  expectedAttemptCount: number;
  reasonCode: typeof RECOVERY_REASON_CODES[number];
}
export interface RecoveryInspection extends RecoveryTarget {
  status: "pending" | "blocked" | "delivered" | "duplicate";
  attemptCount: number;
  lastErrorCode: string | null;
  leaseActive: boolean;
  leasePresent: boolean;
  leaseExpiresAt: Date | null;
  nextAttemptAt: Date;
  providerReceiptRecorded: boolean;
  dispatchingAttemptCount: number;
  unresolvedAttemptCount: number;
  legacyAttemptCount: number;
}
export interface RecoveryResult extends RecoveryTarget {
  requestId: string;
  action: RecoveryRequest["action"];
  requeuedAt: Date;
  alreadyApplied: boolean;
}
export interface RecoveryRepository {
  list(query: RecoveryListQuery): Promise<RecoveryListPage>;
  inspect(target: RecoveryTarget): Promise<RecoveryInspection>;
  recover(request: RecoveryRequest, actor: RecoveryActor): Promise<RecoveryResult>;
}

export class InvalidRecoveryInputError extends Error {
  constructor() { super("Invalid delivery recovery input"); this.name = "InvalidRecoveryInputError"; }
}
export class RecoveryRefusedError extends Error {
  constructor(readonly code: "not_found" | "unsupported_job" | "state_changed" | "request_conflict" | "lease_present") {
    super("Delivery recovery was refused"); this.name = "RecoveryRefusedError";
  }
}

const deliveryErrorCodes = new Set([
  "transport_failure", "response_transport_failure", "delivery_failure", "lock_unavailable",
  "invalid_erasure_response", "invalid_erasure_event", "erasure_signing_failure",
  "invalid_open_response", "invalid_open_claim", "invalid_open_motion_state",
  "missing_open_snapshot", "open_delivery_failure", "open_receipt_conflict", "open_lifecycle_conflict",
  "seal_receipt_conflict",
  "chain_unavailable", "no_roster_commitment", "roster_diverged_from_anchor", "invalid_seal_response", "seal_reconcile",
  "invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation", "seal_signing_failure",
  "seal_deadline_reached", "seal_credential_expired",
  "unknown_open_confirmation",
  "different_parameters", "different_roster", "motion_cancelled", "cancelled_during_anchoring",
  "chain_commitment_mismatch", "proof_commitment_mismatch", "anchoring_incomplete", "anchor_insufficient_funds",
  "chain_unavailable", "seal_reconcile", "no_roster_commitment", "roster_diverged_from_anchor", "invalid_seal_response",
  "invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation",
  "seal_signing_failure", "seal_deadline_reached", "seal_credential_expired",
]);

export function sanitizeRecoveryErrorCode(code: string | null): string | null {
  // Identifier-shaped legacy text can still contain an account name. Only
  // recognized consumer codes and HTTP status identifiers reach the terminal.
  return code !== null && (deliveryErrorCodes.has(code) || code.length === 8 && /^http_[1-5][0-9]{2}$/u.test(code)) ? code : null;
}

const count = z.number().int().min(0).max(2_147_483_647);
const targetSchema = z.strictObject({ kind: z.enum(["open", "erasure"]), jobId: z.uuid().transform((id) => id.toLowerCase()) });
const listSchema = z.strictObject({
  kind: z.enum(["open", "erasure"]).optional(),
  status: z.enum(["blocked", "delivered", "duplicate"]).default("blocked"),
  limit: z.number().int().min(1).max(MAX_RECOVERY_LIST_LIMIT).default(DEFAULT_RECOVERY_LIST_LIMIT),
  after: targetSchema.optional(),
}).refine((value) => (value.status === "blocked" || value.kind === "erasure")
  && (value.after === undefined || value.kind === undefined || value.after.kind === value.kind));
const requestSchema = targetSchema.extend({
  action: z.enum(["requeue", "replay-erasure"]),
  requestId: z.uuid().transform((id) => id.toLowerCase()),
  expectedStatus: z.enum(["blocked", "delivered", "duplicate"]),
  expectedAttemptCount: count,
  reasonCode: z.enum(RECOVERY_REASON_CODES),
}).refine((value) => value.action === "requeue"
  ? value.expectedStatus === "blocked" && ["configuration_repaired", "provider_recovered"].includes(value.reasonCode)
  : value.kind === "erasure" && ["delivered", "duplicate"].includes(value.expectedStatus)
    && ["provider_restore", "legacy_erasure_repair"].includes(value.reasonCode));
const actorSchema = z.strictObject({ uid: count, gid: count });

export function parseRecoveryTarget(input: unknown): RecoveryTarget {
  const parsed = targetSchema.safeParse(input);
  if (!parsed.success) throw new InvalidRecoveryInputError();
  return parsed.data;
}

export function parseRecoveryListQuery(input: unknown): RecoveryListQuery {
  const parsed = listSchema.safeParse(input);
  if (!parsed.success) throw new InvalidRecoveryInputError();
  const { kind, status, limit, after } = parsed.data;
  return { status, limit, ...(kind === undefined ? {} : { kind }), ...(after === undefined ? {} : { after }) };
}

export function parseRecoveryRequest(input: unknown): RecoveryRequest {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw new InvalidRecoveryInputError();
  return parsed.data;
}

export function parseRecoveryActor(input: unknown): RecoveryActor {
  const parsed = actorSchema.safeParse(input);
  if (!parsed.success) throw new InvalidRecoveryInputError();
  return parsed.data;
}

export function createRecoveryService(repository: RecoveryRepository) {
  return {
    list(input: unknown): Promise<RecoveryListPage> {
      return repository.list(parseRecoveryListQuery(input));
    },
    inspect(input: unknown): Promise<RecoveryInspection> {
      return repository.inspect(parseRecoveryTarget(input));
    },
    recover(input: unknown, executionContext: unknown): Promise<RecoveryResult> {
      return repository.recover(parseRecoveryRequest(input), parseRecoveryActor(executionContext));
    },
  };
}
