import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/locales";

/**
 * The legal texts live as Markdown in `content/legal/`, so whoever edits them
 * edits prose rather than JSX, and the diff of a change is the change itself.
 * English is the original, and each translation sits beside it as `<name>.<locale>.md`.
 *
 * Read when a page is requested, because the language depends on the request, so
 * `next.config.ts` has to name this folder for the standalone image to carry it.
 */
const LEGAL_DIRECTORY = path.join(process.cwd(), "content", "legal");

export type LegalDocument = "privacy-policy" | "terms-of-service";

export function readLegalDocument(
  name: LegalDocument,
  locale: Locale = DEFAULT_LOCALE,
): Promise<string> {
  const file = locale === DEFAULT_LOCALE ? `${name}.md` : `${name}.${locale}.md`;
  return readFile(path.join(LEGAL_DIRECTORY, file), "utf8");
}
