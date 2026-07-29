import { en, type Dictionary } from "@/lib/i18n/en";

/**
 * Active dictionary. Only English exists today; when a second locale is added
 * this becomes a lookup by the active locale and nothing else changes.
 */
export const t: Dictionary = en;

export type { Dictionary };

/**
 * Fills `{placeholder}` tokens in a dictionary string.
 *
 *   fill(t.motions.quorumValue, { value: 66 })  →  "66% of eligible weight"
 */
export function fill(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
