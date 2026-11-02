import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

import type { DatabaseClient } from "../../src/database/prisma";
import { DEFAULT_USER_LIFECYCLE_TIMEOUTS, UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

// Opt-in, synthetic, disposable measurement. No production-sized SLA is implied.
// Exit 2 means an uncontended attempt exceeded the existing runtime budget;
// assertion/unexpected failures exit 1. Expected contention timeouts are separate.
type Shape = "owners" | "tenant-preference" | "retained-tenures";
const shapes: Shape[] = ["owners", "tenant-preference", "retained-tenures"];
const exactEnvelope = process.env.CORE_PUBLICATION_PROBE_EXACT_ENVELOPE === "1";
const ms = (start: number) => Math.round((performance.now() - start) * 100) / 100;
const report = (value: object) => console.log(JSON.stringify(value));

function bounded(value: string, maximum: number): number {
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > maximum) throw new Error("Invalid probe bounds");
  return Number(value);
}

async function seed(database: DatabaseClient, size: number, shape: Shape, exact = false) {
  const actor = randomUUID(), organization = randomUUID();
  await database.prisma.user.create({ data: { id: actor, email: `${actor}@example.test`, passwordHash: "synthetic-probe-only" } });
  await database.prisma.organization.create({ data: { id: organization, name: "Synthetic fanout probe" } });
  await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId: actor, organizationId: organization } });
  const units = Array.from({ length: size }, (_, i) => ({ id: randomUUID(), organizationId: organization, number: String(i + 1) }));
  await database.prisma.unit.createMany({ data: units });
  const rows: Array<{ id: string; userId: string; unitId: string; organizationId: string; type: "OWNER" | "TENANT"; validTo: Date | null }> = [];
  for (const unit of units) {
    rows.push({ id: randomUUID(), userId: randomUUID(), unitId: unit.id, organizationId: organization, type: "OWNER", validTo: null });
    if (shape === "tenant-preference") rows.push({ id: randomUUID(), userId: randomUUID(), unitId: unit.id, organizationId: organization, type: "TENANT", validTo: null });
    if (shape === "retained-tenures") for (let i = 0; i < 5; i++) rows.push({ id: randomUUID(), userId: randomUUID(), unitId: unit.id, organizationId: organization, type: "OWNER", validTo: new Date("2020-01-01T00:00:00Z") });
  }
  if (exact) {
    assert.equal(size, 500); assert.equal(shape, "retained-tenures");
    // 500 current + 2,499 ended-tenure accounts + one distinct publisher.
    const removed = rows.pop(); assert.ok(removed?.validTo);
    assert.equal(new Set([actor, ...rows.map((row) => row.userId)]).size, 3_000);
  }
  for (let start = 0; start < rows.length; start += 500) {
    const batch = rows.slice(start, start + 500);
    await database.prisma.user.createMany({ data: batch.map((row) => ({ id: row.userId, email: `${row.userId}@example.test`, passwordHash: "synthetic-probe-only" })) });
    await database.prisma.membership.createMany({ data: batch });
  }
  if (exact) {
    assert.equal(await database.prisma.unit.count({ where: { organizationId: organization } }), 500);
    assert.equal(await database.prisma.user.count(), 3_000);
    assert.equal(await database.prisma.membership.count({ where: { organizationId: organization, validTo: { not: null } } }), 2_499);
  }
  return { actor, organization, expected: rows.filter((row) => row.validTo === null && row.type === (shape === "tenant-preference" ? "TENANT" : "OWNER")).map((row) => row.id).sort(),
    // The sorted conservative superset includes ended tenures and the actor.
    lastUser: [actor, ...rows.map((row) => row.userId)].sort().at(-1)!, candidates: rows.length + 1 };
}
type Audience = Awaited<ReturnType<typeof seed>>;

async function draft(database: DatabaseClient, audience: Audience, shape: Shape) {
  const now = new Date(), opensAt = new Date(now.getTime() + 3_600_000);
  return database.prisma.motion.create({ data: { id: randomUUID(), organizationId: audience.organization, createdByUserId: audience.actor,
    status: "DRAFT", title: "Synthetic fanout", description: "YES approves the synthetic motion; NO retains the current situation.",
    voteType: shape === "tenant-preference" ? "TENANT_VOTING" : "OWNER_VOTING", passingThreshold: "0.5000", quorumThreshold: "0.5000",
    opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000), createdAt: now, updatedAt: now } });
}

async function evidence(pool: Pool, motion: string) {
  return (await pool.query(`SELECT m.status,
    (SELECT count(*)::integer FROM motion_status_transitions WHERE motion_id = m.id) AS transitions,
    (SELECT count(*)::integer FROM notifications WHERE publication_motion_id = m.id) AS notices,
    (SELECT count(*)::integer FROM motion_commands WHERE motion_id = m.id) AS commands,
    (SELECT count(*)::integer FROM motion_roster_snapshots WHERE motion_id = m.id) AS snapshots
    FROM motions m WHERE m.id = $1`, [motion])).rows[0];
}

async function checkPublished(pool: Pool, motion: string, audience: Audience) {
  assert.deepEqual(await evidence(pool, motion), { status: "PUBLISHED", transitions: 1, notices: audience.expected.length, commands: 0, snapshots: 0 });
  const recipients = (await pool.query("SELECT recipient_membership_id FROM notifications WHERE publication_motion_id = $1 ORDER BY recipient_membership_id", [motion])).rows.map((row) => row.recipient_membership_id);
  assert.deepEqual(recipients, audience.expected);
  const row = (await pool.query(`SELECT actor_user_id, publication_format, publication_fence IS NOT NULL AS fenced,
    bool_and(n.created_at = t.changed_at AND n.payload = jsonb_build_object('motionId', t.motion_id)) AS canonical
    FROM motion_status_transitions t JOIN notifications n ON n.publication_transition_id = t.id
    WHERE t.motion_id = $1 GROUP BY t.id`, [motion])).rows[0];
  assert.deepEqual(row, { actor_user_id: audience.actor, publication_format: 1, fenced: true, canonical: true });
}

async function snapshot(pool: Pool, motion: string) {
  return (await pool.query(`SELECT 'motion' AS kind, to_jsonb(m) AS value FROM motions m WHERE id = $1
    UNION ALL SELECT 'journal', to_jsonb(t) FROM motion_status_transitions t WHERE motion_id = $1
    UNION ALL SELECT 'notice', to_jsonb(n) FROM notifications n WHERE publication_motion_id = $1
    ORDER BY kind, value`, [motion])).rows;
}

async function measure(pool: Pool, database: DatabaseClient, audience: Audience, shape: Shape, sample: number, size: number) {
  const motion = await draft(database, audience, shape);
  const repository = createMotionPublicationRepository(database.prisma);
  const before = await snapshot(pool, motion.id);
  const start = performance.now();
  try { assert.equal((await repository.publish(audience.actor, motion.id))?.status, "PUBLISHED"); }
  catch (error) {
    if (!(error instanceof UserLifecycleTimeoutError)) throw error;
    const elapsedMs = ms(start);
    assert.deepEqual(await snapshot(pool, motion.id), before);
    report({ kind: "publication", shape, units: size, candidateUsers: audience.candidates, sample, outcome: "budget-exceeded-rolled-back", elapsedMs });
    return false;
  }
  const elapsedMs = ms(start);
  await checkPublished(pool, motion.id, audience);
  const published = await snapshot(pool, motion.id);
  const replayStart = performance.now();
  assert.equal((await repository.publish(audience.actor, motion.id))?.status, "PUBLISHED");
  const replayMs = ms(replayStart);
  assert.deepEqual(await snapshot(pool, motion.id), published);
  report({ kind: "publication", shape, units: size, candidateUsers: audience.candidates, sample, outcome: "published-and-exact-replay", notices: audience.expected.length, elapsedMs, replayMs });
  return true;
}

async function contention(pool: Pool, database: DatabaseClient, audience: Audience, shape: Shape) {
  const motion = await draft(database, audience, shape), before = await snapshot(pool, motion.id);
  const blocker = await pool.connect();
  let pending: Promise<{ outcome: "timeout"; elapsedMs: number }> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [audience.lastUser]);
    const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const started = performance.now();
    pending = createMotionPublicationRepository(database.prisma).publish(audience.actor, motion.id).then(
      () => { throw new Error("Blocked publication unexpectedly succeeded"); },
      (error: unknown) => { if (!(error instanceof UserLifecycleTimeoutError)) throw error; return { outcome: "timeout" as const, elapsedMs: ms(started) }; },
    );
    void pending.catch(() => {});
    let observed = false;
    for (let i = 0; i < 250; i++) {
      if ((await pool.query("SELECT count(*)::integer AS count FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rows[0].count > 0) { observed = true; break; }
      await delay(10);
    }
    assert.ok(observed, "Expected real lifecycle-lock wait");
    const result = await pending;
    assert.deepEqual(await snapshot(pool, motion.id), before);
    report({ kind: "last-candidate-user-contention", shape, candidateUsers: audience.candidates, observedLockWait: true, ...result, rollback: "exact" });
  } finally {
    await blocker.query("ROLLBACK");
    await pending?.catch(() => {});
    blocker.release();
  }
  // Explicit test/operator-style retry after releasing the known blocker, not
  // automatic retry behavior in the application or a longer transaction budget.
  assert.equal((await createMotionPublicationRepository(database.prisma).publish(audience.actor, motion.id))?.status, "PUBLISHED");
  await checkPublished(pool, motion.id, audience);
}

async function main() {
  const sizes = [...new Set((process.env.CORE_PUBLICATION_PROBE_SIZES ?? (exactEnvelope ? "500" : "10,100,500,1000")).split(",").map((value) => bounded(value, 2000)))];
  const samples = bounded(process.env.CORE_PUBLICATION_PROBE_SAMPLES ?? "3", 5);
  report({ kind: "environment", node: process.version, architecture: process.arch, sizes, samples, timeouts: DEFAULT_USER_LIFECYCLE_TIMEOUTS, synthetic: true, productionAcceptance: false });
  let exceeded = 0;
  if (exactEnvelope) assert.deepEqual(sizes, [500]);
  for (const shape of exactEnvelope ? ["retained-tenures" as const] : shapes) {
    for (const size of sizes) {
      const database = await createPublicationTestDatabase();
      const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
      try {
        const audience = await seed(database, size, shape, exactEnvelope);
        // Explicit fresh planner statistics; no migration/production index changes.
        await pool.query("ANALYZE users; ANALYZE units; ANALYZE memberships;");
        const version = (await pool.query("SHOW server_version")).rows[0].server_version;
        report({ kind: "fixture", shape, units: size, candidateUsers: audience.candidates, expectedNotices: audience.expected.length, postgres: version });
        for (let sample = 1; sample <= samples; sample++) if (!await measure(pool, database, audience, shape, sample, size)) exceeded++;
      } finally { try { await pool.end(); } finally { await database.disconnect(); } }
    }
    // Keep fault injection independent of the scale ceiling: otherwise a large
    // uncontended budget failure can mask the intended lock-timeout/retry check.
    const database = await createPublicationTestDatabase();
    const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
    try { await contention(pool, database, await seed(database, 10, shape), shape); }
    finally { try { await pool.end(); } finally { await database.disconnect(); } }
  }
  report({ kind: "summary", uncontendedBudgetFailures: exceeded, acceptance: "measurement-only" });
  if (exceeded > 0) process.exitCode = 2;
}
main().catch(() => { console.error("Synthetic publication probe failed; no production acceptance"); process.exitCode = 1; });
