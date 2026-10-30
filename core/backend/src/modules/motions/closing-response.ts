import { z } from "zod";

// Inactive response preparation only: no fetch, token, retry, outbox or mutation.
// A class is NOT authority to dispatch, cancel, reopen voting or publish results.
export type ClosingOperation = "cancel" | "seal";
export type ClosingResponse =
  | { kind: "success"; operation: "cancel" }
  | { kind: "success"; operation: "seal"; txHash: string }
  | { kind: "retry" | "rejected" | "reconcile" | "operator"; errorCode: string };

const detailBody = z.object({ detail: z.string() }).strict();
const receiptBody = z.object({ tx_hash: z.string().regex(/^[0-9a-f]{64}$/u) }).strict();
const sealRetries = new Map([
  ["lock is not available", "lock_unavailable"],
  ["chain_unavailable", "chain_unavailable"],
  ["anchoring did not complete, motion is in 'sealing'", "anchoring_incomplete"],
  ["anchor wallet has insufficient funds, motion is in 'sealing'", "anchor_insufficient_funds"],
]);
const sealIntegrity = new Map([
  ["no_roster_commitment", "no_roster_commitment"],
  ["roster_diverged_from_anchor", "roster_diverged_from_anchor"],
  ["local commitment does not match on-chain commitment", "chain_commitment_mismatch"],
  ["motion already has a proof row with a different commitment", "proof_commitment_mismatch"],
]);

export function closingCommandRequest(operation: ClosingOperation, motionId: string) {
  const id = z.uuid().parse(motionId);
  return { method: "POST" as const, path: `/motions/${id}/${operation}` };
}

// Input is a fully read response body. A transport/body-read failure must never
// be substituted with an empty successful body; the future client owns deadlines
// and ambiguous-transport handling. Error bodies/ballots are never returned/logged.
export function classifyClosingResponse(operation: ClosingOperation, status: number, text: string): ClosingResponse {
  const invalid = (): ClosingResponse => ({ kind: "operator", errorCode: `invalid_${operation}_response` });
  // Classify status before JSON: every 500 (including non-JSON) is operator work.
  if ([401, 403, 404, 422].includes(status) || (status >= 500 && status <= 599 && status !== 503)) {
    return { kind: "operator", errorCode: `http_${status}` };
  }
  if (operation === "cancel" && status === 204) return text === "" ? { kind: "success", operation } : invalid();
  if (status !== 409 && status !== 503 && !(operation === "seal" && status === 200)) return invalid();
  let value: unknown;
  try { value = JSON.parse(text); } catch { return invalid(); }
  if (operation === "seal" && status === 200) {
    const receipt = receiptBody.safeParse(value);
    return receipt.success ? { kind: "success", operation, txHash: receipt.data.tx_hash } : invalid();
  }
  const parsed = detailBody.safeParse(value);
  if (!parsed.success) return invalid();
  const detail = parsed.data.detail;
  if (operation === "cancel") {
    if (status === 409 && detail === "motion is sealing or sealed") return { kind: "rejected", errorCode: "sealing_or_sealed" };
    if (status === 503 && detail === "lock is not available") return { kind: "retry", errorCode: "lock_unavailable" };
  } else {
    if (status === 409 && detail === "motion is not open") return { kind: "reconcile", errorCode: "motion_not_open" };
    const code = (status === 503 ? sealRetries : sealIntegrity).get(detail);
    if (code !== undefined) return { kind: status === 503 ? "retry" : "operator", errorCode: code };
  }
  return invalid();
}
