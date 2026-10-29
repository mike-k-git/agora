import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { publicationCandidateSql } from "./publication-sql";
import { PUBLICATION_MIGRATION } from "../../prisma/publication-migration";

const urls = new WeakMap<DatabaseClient, string>();

/** Test-only isolation: historical baseline, optional legacy seed, actual migration.
 * Dropping the generated disposable database replaces deletion of immutable history.
 */
export async function createPublicationTestDatabase(beforeUpgrade?: (database: DatabaseClient) => Promise<void>): Promise<DatabaseClient> {
  const source = process.env.TEST_DATABASE_URL;
  if (!source || !decodeURIComponent(new URL(source).pathname.slice(1)).endsWith("_test")) {
    throw new Error("Publication compatibility requires TEST_DATABASE_URL ending in _test");
  }
  const url = new URL(source), adminUrl = new URL(source);
  adminUrl.pathname = "/postgres";
  const name = `agora_compat_${randomUUID().replaceAll("-", "")}_test`;
  url.pathname = `/${name}`;
  const admin = new Pool({ connectionString: adminUrl.toString() });
  let pool: Pool | undefined, database: DatabaseClient | undefined, created = false;
  try {
    await admin.query(`CREATE DATABASE "${name}"`); created = true;
    pool = new Pool({ connectionString: url.toString() });
    const root = resolve(__dirname, "../../prisma/migrations");
    for (const entry of (await readdir(root, { withFileTypes: true })).filter((item) => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name >= PUBLICATION_MIGRATION) continue;
      await pool.query(await readFile(resolve(root, entry.name, "migration.sql"), "utf8"));
    }
    database = createDatabaseClient(url.toString());
    urls.set(database, url.toString());
    // Genuine historical exceptions are seeded while only the old schema
    // exists. This callback cannot bypass a guard in an already-upgraded DB.
    await beforeUpgrade?.(database);
    await pool.query(await publicationCandidateSql());
    for (const entry of (await readdir(root, { withFileTypes: true })).filter((item) => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name > PUBLICATION_MIGRATION) await pool.query(await readFile(resolve(root, entry.name, "migration.sql"), "utf8"));
    }
    const client = database, inspection = pool;
    const wrapped: DatabaseClient = {
      ...client,
      async disconnect() {
        try {
          const disabled = await inspection.query("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'O'");
          if (disabled.rowCount !== 0) throw new Error("Compatibility case left a database guard disabled");
          const required = ["motion_status_transitions_immutable", "motions_immutable",
            "motions_record_status_transition", "motions_stamp_status_transition",
            "motions_cancellation_metadata_write_once", "motions_publication_content_guard",
            "notifications_publication_guard", "memberships_publication_recipient_identity",
             "publication_complete_at_commit", "motion_decision_aggregates_immutable",
             "motion_decision_aggregates_binding", "motions_require_terminal_aggregate"];
          const installed = await inspection.query("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY($1::text[]) AND tgenabled = 'O'", [required]);
          if (installed.rowCount !== required.length) throw new Error("Compatibility case removed a required publication/journal guard");
        } finally {
          try { await client.disconnect(); } finally {
            try { await inspection.end(); } finally {
              try { await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
            }
          }
        }
      },
    };
    urls.set(wrapped, url.toString());
    return wrapped;
  } catch (error) {
    try { await database?.disconnect(); } finally {
      try { await pool?.end(); } finally {
        try { if (created) await admin.query(`DROP DATABASE "${name}"`); } finally { await admin.end(); }
      }
    }
    throw error;
  }
}

export function publicationDatabaseUrl(database: DatabaseClient): string {
  const url = urls.get(database);
  if (!url) throw new Error("Expected an isolated publication compatibility database");
  return url;
}

/** Ordinary new fixture: complete DRAFT, actual attributed publication and fanout.
 * Later tests may advance status but cannot rewrite the published policy/content.
 */
export async function publishFixtureMotion(database: DatabaseClient, input: {
  motionId: string; organizationId: string; actorUserId: string;
  voteType?: "OWNER_VOTING" | "TENANT_VOTING";
}): Promise<void> {
  const { motionId, organizationId, actorUserId } = input;
  if (!await database.prisma.organizationAdmin.findFirst({ where: { userId: actorUserId, organizationId } })) {
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId: actorUserId, organizationId } });
  }
  const now = new Date(), opensAt = new Date(now.getTime() + 3_600_000);
  await database.prisma.motion.create({ data: {
    id: motionId, organizationId, status: "DRAFT", title: "Compatibility fixture",
    description: "YES approves the fixture; NO retains the current situation.",
    voteType: input.voteType ?? "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000",
    opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000),
    createdAt: now, updatedAt: now, createdByUserId: actorUserId,
  } });
  const published = await createMotionPublicationRepository(database.prisma).publish(actorUserId, motionId);
  if (published?.status !== "PUBLISHED") throw new Error("Compatibility fixture publication failed");
}
