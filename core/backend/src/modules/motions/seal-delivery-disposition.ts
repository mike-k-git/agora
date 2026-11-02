import { z } from "zod";

// Trusted internal diagnostics selected in #265 / #271, not provider text or
// caller-supplied retry authority. The HTTP client/mapper are composed separately.
export const sealFailureDiagnosticSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("documented-retry"), errorCode: z.enum([
    "anchor_insufficient_funds", "anchoring_incomplete", "lock_unavailable", "chain_unavailable",
  ]) }),
  z.strictObject({ kind: z.literal("transport-unknown"), errorCode: z.enum([
    "transport_failure", "response_transport_failure",
  ]) }),
  z.strictObject({ kind: z.literal("reconcile-required"), errorCode: z.literal("seal_reconcile") }),
  z.strictObject({ kind: z.literal("operator-required"), errorCode: z.union([
    z.enum(["no_roster_commitment", "roster_diverged_from_anchor", "chain_commitment_mismatch",
      "proof_commitment_mismatch", "invalid_seal_response"]),
    z.string().length(8).regex(/^http_(?:401|403|404|422|5[0-9]{2})$/u).refine((code) => code !== "http_503"),
  ]) }),
]);

export const sealLocalFailureSchema = z.strictObject({
  // Expected durable phase only. A trusted caller must additionally know fetch
  // was never entered; a timeout/abort after fetch belongs to transport-unknown.
  phase: z.enum(["claimed", "dispatching"]),
  errorCode: z.enum(["invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation",
    "seal_signing_failure", "seal_deadline_reached", "seal_credential_expired"]),
});

export type SealFailureDiagnostic = z.infer<typeof sealFailureDiagnosticSchema>;
export type SealLocalFailure = z.infer<typeof sealLocalFailureSchema>;
