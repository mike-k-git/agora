import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The legal texts live as Markdown in `content/legal/`, so whoever edits them
 * edits prose rather than JSX, and the diff of a change is the change itself.
 *
 * Read only by statically rendered pages, which means at build time: the
 * standalone image serves the rendered HTML.
 */
const LEGAL_DIRECTORY = path.join(process.cwd(), "content", "legal");

export type LegalDocument = "privacy-policy" | "terms-of-service";

export function readLegalDocument(name: LegalDocument): Promise<string> {
  return readFile(path.join(LEGAL_DIRECTORY, `${name}.md`), "utf8");
}
