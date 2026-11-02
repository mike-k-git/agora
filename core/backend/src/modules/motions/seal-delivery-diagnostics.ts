import type { SealObservation } from "./vms-seal-client";

export type SealFailureObservation = Exclude<SealObservation, { kind: "anchor-receipt" }>;
export interface SealDeliveryDiagnostic {
  kind: SealFailureObservation["kind"];
  errorCode: string;
}

const retries = new Set([
  "anchor_insufficient_funds", "anchoring_incomplete", "lock_unavailable", "chain_unavailable",
]);
const operators = new Set([
  "no_roster_commitment", "roster_diverged_from_anchor", "chain_commitment_mismatch",
  "proof_commitment_mismatch", "invalid_seal_response",
]);
const local = new Set([
  "invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation",
  "seal_signing_failure", "seal_deadline_reached", "seal_credential_expired",
]);

// Inactive mapping only, selected in #265. No retry, DB write, logging or recovery
// authority. Keep the original attempt phase/evidence outside this diagnostic;
// in particular, not-sent does not mean dispatch permission was never recorded.
// Receipts are handled separately and are never converted to results here.
export function toSealDeliveryDiagnostic(observation: Readonly<SealFailureObservation>): SealDeliveryDiagnostic {
  const invalid = (): SealDeliveryDiagnostic => ({ kind: "operator-required", errorCode: "invalid_seal_response" });
  const { kind, errorCode } = observation;
  switch (kind) {
    case "documented-retry":
      return retries.has(errorCode) ? { kind, errorCode } : invalid();
    case "transport-unknown":
      if (errorCode === "seal_transport_failure") return { kind, errorCode: "transport_failure" };
      if (errorCode === "seal_response_transport_failure") return { kind, errorCode: "response_transport_failure" };
      return invalid();
    case "reconcile-required":
      return errorCode === "motion_not_open" ? { kind, errorCode: "seal_reconcile" } : invalid();
    case "operator-required": {
      // Match the status-first classifier, not the recovery terminal's broader
      // historical http_NNN display allowlist. A malformed 503 is not retryable.
      const status = typeof errorCode === "string" && errorCode.length === 8 && /^http_[1-5][0-9]{2}$/u.test(errorCode)
        ? Number(errorCode.slice(5)) : NaN;
      return operators.has(errorCode) || [401, 403, 404, 422].includes(status)
        || status >= 500 && status <= 599 && status !== 503
        ? { kind, errorCode } : invalid();
    }
    case "not-sent":
      return local.has(errorCode) ? { kind, errorCode } : invalid();
    default:
      return invalid();
  }
}
