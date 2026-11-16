import type { CoreResult } from "@/lib/schemas/motion-result";
import { ApiClientError } from "@/lib/api/client";

export const RESULT_ROWS = [
  "tallyYes",
  "tallyNo",
  "passingThreshold",
  "quorumThreshold",
  "eligibleWeight",
  "eligibleUnitCount",
  "ballotUnitCount",
] as const;

export function resultRows(
  result: CoreResult,
): { key: (typeof RESULT_ROWS)[number]; value: string }[] {
  return RESULT_ROWS.map((key) => ({ key, value: String(result[key]) }));
}

export function resultState(error: unknown): "state" | "error" {
  if (error instanceof ApiClientError && (error.status === 409 || error.status === 501))
    return "state";
  return "error";
}
