import type { OrgRef } from "@/lib/api/types";

/**
 * How lists coming from several buildings are ordered.
 *
 * Lives here rather than in `src/lib/mock/store.ts` because both data paths
 * need it: the demo store sorts records it made up, and the Core path sorts
 * records it assembled from several upstream calls. If only one of them sorted,
 * the same screen would be ordered differently depending on a deployment flag,
 * and the difference would only surface in the demo.
 */

/**
 * Compares the human-facing numbers of two records — `1A` before `2A`, `4.2`
 * before `4.10`.
 *
 * Plain `localeCompare` with `numeric` handles both clause numbers and unit
 * numbers because both are digit-and-letter mixes where the digits are meant to
 * read as quantities rather than characters.
 */
export function compareRecordNumber(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Orders records that came from several buildings.
 *
 * Motions and proposals interleave: "closing soonest" and "most supported" mean
 * the same thing everywhere, so mixing them is what the reader wants. Clauses
 * and units do not: `4.2` and `1A` exist in every building, and interleaving
 * them would produce a list where neighbouring rows are unrelated. Those group
 * by building first and let the badge on each card mark the seam.
 */
export function byBuildingThen<T extends { org: OrgRef }>(
  records: T[],
  within: (a: T, b: T) => number,
): T[] {
  return records.sort(
    (a, b) => a.org.name.localeCompare(b.org.name) || within(a, b),
  );
}
