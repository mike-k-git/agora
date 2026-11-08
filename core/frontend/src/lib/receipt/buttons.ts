import type { BallotUnit } from "@/lib/api/ballot-client";
import type { OrgMembership } from "@/lib/api/types";

/** The units with a receipt, in Core's order. A unit without a number in the session keeps its ID as the label. */
export function receiptRows(
  unitIds: string[],
  scope: OrgMembership[],
  orgId: string,
): BallotUnit[] {
  const numbers = new Map<string, string>();
  for (const held of scope.find((b) => b.orgId === orgId)?.units ?? []) {
    if (held.unitId !== null && held.unit !== null) numbers.set(held.unitId, held.unit);
  }
  return unitIds.map((unitId) => ({ unitId, label: numbers.get(unitId) ?? unitId }));
}

/** The text of a receipt file. The download and "Verify vote" both use it, so both give one verdict. */
export function receiptText(envelope: unknown): string {
  return JSON.stringify(envelope, null, 2);
}

export function receiptFileName(motionId: string, unitId: string) {
  return `receipt-${motionId}-${unitId}.json`;
}
