import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import type { PrismaClient } from "../../src/generated/prisma/client";
import { createScheduledCloseRepository } from "../../src/modules/motions/close-enqueue";

test("scheduled close invalid target/discovery/options fail before database access", async () => {
  let calls = 0;
  const prisma = new Proxy({}, { get() { calls++; throw new Error("Database must not be accessed"); } }) as PrismaClient;
  const repository = createScheduledCloseRepository(prisma);
  for (const value of ["", "not-a-uuid", "../other?PRIVATE"]) await assert.rejects(repository.prepareScheduledClose(value), /^Error: Invalid scheduled close target$/u);
  for (const limit of [0, -1, 101, 1.5, NaN, Infinity]) await assert.rejects(repository.listDueCloseCandidates(limit), /^Error: Invalid scheduled close discovery bounds$/u);
  await assert.rejects(repository.listDueCloseCandidates(1, "PRIVATE"), /^Error: Invalid scheduled close discovery bounds$/u);
  assert.throws(() => createScheduledCloseRepository(prisma, { lifecycleTimeouts: { lockTimeoutMs: 0, statementTimeoutMs: 100 } }));
  assert.equal(calls, 0);
});

test("scheduled close keeps native post-wait inclusive cutoff and remains absent from runtime composition", () => {
  // Source-level equality regression: executing at the exact physical DB-clock
  // microsecond is not a deterministic integration seam. Real before/after waits
  // and native first-confirmation equality are tested against PostgreSQL separately.
  const root = resolve(__dirname, "../../src");
  const source = readFileSync(resolve(root, "modules/motions/close-enqueue.ts"), "utf8");
  assert.match(source, /m\.closes_at <= observed\.now AS due/u);
  assert.match(source, /WITH observed AS MATERIALIZED \(SELECT clock_timestamp\(\) AS now\)/u);
  assert.doesNotMatch(source, /new Date\(|Date\.now\(/u);
  for (const file of ["app.ts", "index.ts"]) assert.doesNotMatch(readFileSync(resolve(root, file), "utf8"), /close-enqueue|createScheduledCloseRepository/u);
});
