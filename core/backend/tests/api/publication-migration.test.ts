import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { publicationMigrationPath, renderPublicationMigration } from "../../prisma/publication-migration";

test("versioned publication migration matches the shared eligibility and reviewed template byte for byte", async () => {
  const sql = await readFile(publicationMigrationPath, "utf8");
  assert.equal(sql, await renderPublicationMigration());
  assert.ok(!sql.includes("/* SHARED_MOTION_ELIGIBILITY */"));
  assert.ok(sql.includes("SET LOCAL lock_timeout = '3s'"));
  assert.ok(sql.includes("SET LOCAL statement_timeout = '4s'"));
  assert.ok(sql.includes("SET LOCAL transaction_timeout = '60s'"));
});
