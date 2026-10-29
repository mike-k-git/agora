import { z } from "zod";

const hex = z.string().regex(/^[0-9a-f]{64}$/u);
const decimal = z.string().regex(/^(?:0|[1-9][0-9]*)\.[0-9]{4}$/u);
const ratio = z.string().regex(/^(?:0\.[0-9]{4}|1\.0000)$/u);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const contextSchema = z.strictObject({ motionId: z.uuid(), frozenUnitCount: count });
const bodySchema = z.strictObject({
  motion_id: z.uuid(),
  outcome: z.enum(["passed", "failed", "no_quorum"]),
  tally_yes: decimal,
  tally_no: decimal,
  quorum_met: z.boolean(),
  sealed_root: hex,
  anchored_tx: hex,
  sealed_at: z.iso.datetime(),
  signed_decision: z.strictObject({
    primitive: hex,
    signature: z.string().regex(/^[0-9a-f]{130}$/u),
    preimage_version: z.literal(1),
  }),
  roster_root: hex,
  threshold: ratio.refine((value) => value !== "0.0000"),
  quorum_basis: z.enum(["headcount", "weight"]),
  quorum_threshold: ratio,
  leaf_count: count,
});

/** Parsed wire data only: NOT a verified decision, signature or ballot count.
 * No transport, authority check, persistence, logging or lifecycle transition.
 * Inactive: reviewed #255 fixtures are consumer-tested; authenticated transport,
 * decision integrity and lifecycle/consumer activation acceptance remain gates.
 */
export type ParsedVmsTally = z.infer<typeof bodySchema>;
export type TallyReadResult =
  | { kind: "parsed"; tally: ParsedVmsTally }
  | { kind: "rejected"; errorCode: "motion_not_sealed" }
  | { kind: "operator"; errorCode: "invalid_tally_context" | "invalid_tally_response" | "tally_upstream_failure" };

// The caller must supply the authenticated/scoped motion and the number of
// DISTINCT units in its immutable snapshot, never candidate users, notices,
// live memberships or a provider-supplied bound. Public DTOs remain separate.
export function parseVmsTallyRead(
  context: Readonly<{ motionId: string; frozenUnitCount: number }>,
  status: number,
  body: unknown,
): TallyReadResult {
  const target = contextSchema.safeParse(context);
  if (!target.success) return { kind: "operator", errorCode: "invalid_tally_context" };
  // An integrity/server failure stays operator-required even for a non-JSON
  // body. Never manufacture an empty tally or infer permission to retry SEAL.
  if (Number.isInteger(status) && (status >= 500 && status <= 599 || [401, 403, 404, 422].includes(status))) {
    return { kind: "operator", errorCode: "tally_upstream_failure" };
  }
  if (status === 409) {
    const error = z.strictObject({ detail: z.literal("motion is not sealed") }).safeParse(body);
    if (error.success) return { kind: "rejected", errorCode: "motion_not_sealed" };
  }
  if (status !== 200) return { kind: "operator", errorCode: "invalid_tally_response" };
  const result = bodySchema.safeParse(body);
  if (!result.success || result.data.motion_id !== target.data.motionId
    || result.data.leaf_count > target.data.frozenUnitCount) {
    return { kind: "operator", errorCode: "invalid_tally_response" };
  }
  // Missing count is never defaulted, nor inferred from tally weights or an
  // unavailable receipt. Keep decimal/time strings and unsigned count intact.
  return { kind: "parsed", tally: result.data };
}
