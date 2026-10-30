import { z } from "zod";

const stateSchema = z.strictObject({
  motion_id: z.uuid(),
  motion_status: z.enum(["anchoring", "open", "sealing", "sealed", "cancelled"]),
  anchored_tx: z.string().regex(/^[0-9a-f]{64}$/u).nullable(),
  on_chain: z.boolean().nullable(),
}).refine((state) => ["anchoring", "sealing"].includes(state.motion_status) || state.on_chain === null);

export type ObservedVmsMotionState = z.infer<typeof stateSchema>;
export type MotionStateReadResult =
  | { kind: "observed"; state: ObservedVmsMotionState }
  | { kind: "operator"; errorCode: "invalid_state_context" | "invalid_state_response" | "state_upstream_failure" };

/** Pure inactive wire parser. An observation is not verified chain evidence,
 * a Core transition, dispatch permission, a result, or a fresh DB authorization.
 * The future transport must authenticate the read with the service token.
 */
export function parseVmsMotionState(motionId: string, status: number, body: unknown): MotionStateReadResult {
  if (!z.uuid().safeParse(motionId).success) return { kind: "operator", errorCode: "invalid_state_context" };
  // Check status first; raw/non-JSON errors must not mask authentication, routing
  // or integrity failures. In particular, 404 never authorizes recreating OPEN.
  if ([401, 403, 404, 422].includes(status) || Number.isInteger(status) && status >= 500 && status <= 599) {
    return { kind: "operator", errorCode: "state_upstream_failure" };
  }
  if (status !== 200) return { kind: "operator", errorCode: "invalid_state_response" };
  const parsed = stateSchema.safeParse(body);
  if (!parsed.success || parsed.data.motion_id !== motionId) return { kind: "operator", errorCode: "invalid_state_response" };
  return { kind: "observed", state: parsed.data };
}

const contextSchema = z.strictObject({
  motionId: z.uuid(), coreStatus: z.literal("SEAL_IN_PROGRESS"), sealDue: z.literal(true),
});
export type SealReconciliationRequirement =
  | "resolve-existing-open" | "review-due-seal" | "reconcile-pending-seal"
  | "validate-tally" | "reconcile-cancellation";
export type SealReconciliationPlan =
  | { kind: "required"; requirement: SealReconciliationRequirement; observation: ObservedVmsMotionState }
  | Exclude<MotionStateReadResult, { kind: "observed" }>
  | { kind: "operator"; errorCode: "invalid_seal_reconciliation_context" };

/** Preparation for #212's SEAL 409 reconciliation, NOT a command executor.
 * Trusted caller must establish due=true using native post-lock DB time and
 * immutable closesAt, not JS Date rounding or an upstream/browser assertion.
 * Durable command/attempt generation, authority, stop evidence and observation
 * freshness must be fenced/rechecked by the future DB workflow before acting.
 */
export function prepareSealReconciliation(
  context: Readonly<{ motionId: string; coreStatus: string; sealDue: boolean }>,
  status: number,
  body: unknown,
): SealReconciliationPlan {
  const target = contextSchema.safeParse(context);
  if (!target.success) return { kind: "operator", errorCode: "invalid_seal_reconciliation_context" };
  const result = parseVmsMotionState(target.data.motionId, status, body);
  if (result.kind !== "observed") return result;
  const requirements: Record<ObservedVmsMotionState["motion_status"], SealReconciliationRequirement> = {
    anchoring: "resolve-existing-open",
    open: "review-due-seal",
    sealing: "reconcile-pending-seal",
    sealed: "validate-tally",
    cancelled: "reconcile-cancellation",
  };
  // Neither on_chain:true nor a transaction hash substitutes for resolving the
  // relevant proof/lifecycle. In particular, never turn cancelled into OPEN or
  // sealing/sealed into a verified result, even when an anchor may have landed.
  return { kind: "required", requirement: requirements[result.state.motion_status], observation: result.state };
}
