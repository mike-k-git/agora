import { readFile } from "node:fs/promises";
import { publicationMigrationPath } from "../../prisma/publication-migration";

// Historical upgrade probes install the ACTUAL static migration, never a freshly
// rendered replacement that could conceal drift from the versioned artifact.
export async function publicationCandidateSql(): Promise<string> {
  return readFile(publicationMigrationPath, "utf8");
}
