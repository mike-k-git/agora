import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { Prisma } from "../../src/generated/prisma/client";
import { eligibleMotionMemberships } from "../../src/modules/motions/eligibility";

// Render only fixed internal SQL identifiers. This is NOT a migration installer
// or runtime file loader: the SQL proposal stays within disposable test DBs.
export async function publicationCandidateSql(): Promise<string> {
  const template = await readFile(resolve(__dirname, "../fixtures/motion-publication-candidate.sql"), "utf8");
  const marker = "/* SHARED_MOTION_ELIGIBILITY */";
  if (template.split(marker).length !== 2) throw new Error("Expected one shared eligibility marker");
  const query = eligibleMotionMemberships({
    organizationId: Prisma.raw("motion.organization_id"),
    voteType: Prisma.raw("motion.vote_type"),
    atTime: Prisma.raw("at_time"),
  });
  if (query.values.length !== 0) throw new Error("Candidate function must use fixed SQL identifiers only");
  return template.replace(marker, query.text);
}
