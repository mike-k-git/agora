import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { Prisma } from "../src/generated/prisma/client";
import { eligibleMotionMemberships } from "../src/modules/motions/eligibility";

export const PUBLICATION_MIGRATION = "20261023100000_add_motion_publication";
export const publicationMigrationPath = resolve(__dirname, "migrations", PUBLICATION_MIGRATION, "migration.sql");

// Build/review tooling only, never imported by application composition. The
// versioned artifact is checked, not regenerated, by verification/deployment.
export async function renderPublicationMigration(): Promise<string> {
  const template = await readFile(resolve(__dirname, "templates/motion-publication.sql"), "utf8");
  const marker = "/* SHARED_MOTION_ELIGIBILITY */";
  if (template.split(marker).length !== 2) throw new Error("Expected one shared eligibility marker");
  const query = eligibleMotionMemberships({
    organizationId: Prisma.raw("motion.organization_id"),
    voteType: Prisma.raw("motion.vote_type"),
    atTime: Prisma.raw("at_time"),
  });
  if (query.values.length !== 0) throw new Error("Migration function must use fixed SQL identifiers only");
  return template.replace(marker, query.text).replace(/[\t ]+$/gmu, "");
}

async function main(): Promise<void> {
  const mode = process.argv.slice(2);
  if (mode.length !== 1 || !["--check", "--write"].includes(mode[0]!)) {
    throw new Error("Usage: tsx prisma/publication-migration.ts --check|--write");
  }
  const rendered = await renderPublicationMigration();
  if (mode[0] === "--write") {
    await mkdir(resolve(publicationMigrationPath, ".."), { recursive: true });
    await writeFile(publicationMigrationPath, rendered);
  } else if (await readFile(publicationMigrationPath, "utf8") !== rendered) {
    throw new Error("Publication migration differs from the shared eligibility/template; review the artifact, do not rewrite an applied migration");
  }
}

if (require.main === module) void main().catch(() => {
  process.stderr.write("Publication migration verification failed; inspect the template and versioned artifact.\n");
  process.exitCode = 1;
});
