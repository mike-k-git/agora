import { assertAccountErased } from "../helpers/account-erasure-result";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { InactiveUserError, UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createMotionCatalogRepository, MotionDraftConflictError } from "../../src/modules/motions/catalog-repository";
import { createMotionPublicationRepository, MotionPublicationConflictError } from "../../src/modules/motions/publication-repository";
import { motionPublicationRoutes } from "../../src/modules/motions/publication-routes";
import { createMotionPublicationService } from "../../src/modules/motions/publication-service";
import { createMotionsRepository } from "../../src/modules/motions/repository";
import { createMembershipsRepository } from "../../src/modules/memberships/repository";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";
import { publicationCandidateSql } from "../helpers/publication-sql";
import { PUBLICATION_MIGRATION } from "../../prisma/publication-migration";

// The pre-publication baseline is seeded before the actual production migration
// in a NEW database per case. Upgrade failures must not alter that old schema.
const url = process.env.TEST_DATABASE_URL;
if (!url || !decodeURIComponent(new URL(url).pathname.slice(1)).endsWith("_test")) throw new Error("Publication candidate requires a test database");
const testUrl = url;
const passwordHash = "synthetic-publication-password-hash";
interface Fixture {
  pool: Pool; database: DatabaseClient; admin: string; owner: string; tenant: string; other: string;
  organization: string; unit: string; ownerMembership: string; tenantMembership: string;
  legacy: string; journalOnly: string;
}
async function fixture(callback: (f: Fixture) => Promise<void>, installCandidate = true) {
  const adminUrl = new URL(testUrl); adminUrl.pathname = "/postgres";
  const adminPool = new Pool({ connectionString: adminUrl.toString() });
  const name = `agora_publication_${randomUUID().replaceAll("-", "")}_test`;
  const databaseUrl = new URL(testUrl); databaseUrl.pathname = `/${name}`;
  let pool: Pool | undefined, database: DatabaseClient | undefined, created = false;
  try {
    await adminPool.query(`CREATE DATABASE "${name}"`); created = true;
    pool = new Pool({ connectionString: databaseUrl.toString() });
    const migrations = resolve(__dirname, "../../prisma/migrations");
    for (const entry of (await readdir(migrations, { withFileTypes: true })).filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name >= PUBLICATION_MIGRATION) continue;
      await pool.query(await readFile(resolve(migrations, entry.name, "migration.sql"), "utf8"));
    }
    database = createDatabaseClient(databaseUrl.toString());
    const [admin, owner, tenant, other, organization, unit, ownerMembership, tenantMembership, legacy, journalOnly] = Array.from({ length: 10 }, () => randomUUID()) as [string,string,string,string,string,string,string,string,string,string];
    for (const id of [admin, owner, tenant, other]) await database.prisma.user.create({ data: { id, email: `${id}@example.test`, passwordHash } });
    await database.prisma.organization.create({ data: { id: organization, name: "Synthetic publication" } });
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId: organization, userId: admin } });
    await database.prisma.unit.create({ data: { id: unit, organizationId: organization, number: "1" } });
    await database.prisma.membership.createMany({ data: [
      { id: ownerMembership, organizationId: organization, unitId: unit, userId: owner, type: "OWNER" },
      { id: tenantMembership, organizationId: organization, unitId: unit, userId: tenant, type: "TENANT" },
    ] });
    // Genuine pre-candidate records, not production legacy flags or disabled guards.
    for (const [id, status] of [[legacy, "PUBLISHED"], [journalOnly, "DRAFT"]] as const) {
      await database.prisma.motion.create({ data: { id, ...fields(organization), status, createdAt: new Date(), updatedAt: new Date() } });
    }
    await database.prisma.motion.update({ where: { id: journalOnly }, data: { status: "PUBLISHED" } });
    await database.prisma.notification.create({ data: { id: randomUUID(), type: "LEGACY_TEST", recipientMembershipId: ownerMembership, title: "Retained legacy notice", payload: { legacy: true } }, select: { id: true } });
    if (installCandidate) await pool.query(await publicationSql());
    await callback({ pool, database, admin, owner, tenant, other, organization, unit, ownerMembership, tenantMembership, legacy, journalOnly });
  } finally {
    await database?.disconnect(); await pool?.end();
    try { if (created) await adminPool.query(`DROP DATABASE "${name}"`); } finally { await adminPool.end(); }
  }
}
function publicationSql() {
  return publicationCandidateSql();
}

async function schemaSnapshot(pool: Pool) {
  return (await pool.query(`
    SELECT 'column' kind, table_name || '.' || column_name name,
      data_type || ':' || udt_name || ':' || is_nullable definition
      FROM information_schema.columns WHERE table_schema = 'public'
    UNION ALL SELECT 'constraint', conname, pg_get_constraintdef(oid)
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace
    UNION ALL SELECT 'trigger', tgname, pg_get_triggerdef(oid)
      FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN
        (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)
    UNION ALL SELECT 'function', proname, pg_get_functiondef(oid)
      FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'index', indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
    ORDER BY 1, 2, 3
  `)).rows;
}

async function legacySnapshot(f: Fixture) {
  return (await f.pool.query(`
    SELECT 'motion' kind, to_jsonb(m) value FROM motions m WHERE id = ANY($1::uuid[])
    UNION ALL SELECT 'journal', to_jsonb(j) FROM motion_status_transitions j WHERE motion_id = ANY($1::uuid[])
    UNION ALL SELECT 'notice', to_jsonb(n) FROM notifications n WHERE type = 'LEGACY_TEST'
    ORDER BY 1, 2
  `, [[f.legacy, f.journalOnly]])).rows;
}
function fields(organizationId: string) {
  const opensAt = new Date(Date.now() + 3_600_000);
  return { organizationId, title: "Read this ordinary motion", description: "YES approves; NO keeps the current situation.",
    voteType: "OWNER_VOTING" as "OWNER_VOTING" | "TENANT_VOTING", quorumThreshold: "0.5000", passingThreshold: "0.5000",
    opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000) };
}
async function draft(f: Fixture, overrides: Partial<ReturnType<typeof fields>> = {}) {
  const created = await createMotionCatalogRepository(f.database.prisma).createDraft(f.admin, { ...fields(f.organization), ...overrides });
  assert.ok(created); return created;
}
async function counts(f: Fixture, motionId: string) {
  const row = (await f.pool.query<{ status: string; transitions: number; notices: number }>(`SELECT status,
    (SELECT count(*)::integer FROM motion_status_transitions WHERE motion_id = m.id) transitions,
    (SELECT count(*)::integer FROM notifications WHERE publication_motion_id = m.id) notices
    FROM motions m WHERE m.id = $1`, [motionId])).rows[0]!;
  return row;
}
async function waitFor(f: Fixture, predicate: string, minimum = 1) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const row = (await f.pool.query<{ count: number }>(`SELECT count(*)::integer count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND (${predicate})`)).rows[0]!;
    if (row.count >= minimum) return;
    await delay(10);
  }
  throw new Error("Expected publication lock wait");
}
async function appContext(f: Fixture, registered = true) {
  const accessTokens = createAccessTokenService(randomBytes(32));
  const auth = createAuthService({ repository: createAuthRepository(f.database.prisma), passwords: await createPasswordService(), accessTokens, refreshCredentials: createRefreshCredentialService() });
  const repository = createMotionPublicationRepository(f.database.prisma);
  const app = buildMotionCatalogTestApp(auth, createMotionCatalogRepository(f.database.prisma), { database: f.database, documentationEnabled: true });
  if (registered) app.register(motionPublicationRoutes, { auth, publication: createMotionPublicationService(repository) });
  await app.ready();
  return { app, headers: async (userId = f.admin) => ({ authorization: `Bearer ${await accessTokens.issue(userId)}` }) };
}

test("publication candidate atomically commits real HTTP metadata, publisher journal and per-membership notices, with no OPEN", async () => {
  await fixture(async (f) => {
    const row = await draft(f), { app, headers } = await appContext(f);
    try {
      const request = { method: "POST" as const, url: `/motions/${row.id}/publish`, headers: await headers(), payload: {} };
      const response = await app.inject(request);
      assert.equal(response.statusCode, 200); assert.equal(response.headers["cache-control"], "no-store");
      assert.equal(response.json().status, "PUBLISHED"); assert.equal(typeof response.json().publishedAt, "string");
      assert.equal(response.json().actorUserId, undefined); assert.equal(response.json().recipients, undefined);
      const journal = await f.database.prisma.motionStatusTransition.findFirstOrThrow({ where: { motionId: row.id } });
      assert.equal(journal.actorUserId, f.admin); assert.equal(response.json().publishedAt, journal.changedAt.toISOString());
      const notices = (await f.pool.query("SELECT * FROM notifications WHERE publication_motion_id = $1", [row.id])).rows;
      assert.equal(notices.length, 1); assert.equal(notices[0]!.recipient_membership_id, f.ownerMembership);
      assert.equal(notices[0]!.publication_transition_id, journal.id.toString());
      assert.equal((await f.pool.query("SELECT n.created_at = j.changed_at exact FROM notifications n JOIN motion_status_transitions j ON j.id = n.publication_transition_id WHERE n.publication_motion_id = $1", [row.id])).rows[0]!.exact, true);
      assert.equal((await app.inject(request)).body, response.body);
      assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
      assert.equal((await f.pool.query("SELECT id FROM notifications WHERE publication_motion_id = $1", [row.id])).rows[0]!.id, notices[0]!.id);
      assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: row.id } }), 0);
      assert.equal(await f.database.prisma.motionRosterSnapshot.count({ where: { motionId: row.id } }), 0);
    } finally { await app.close(); }
  });
});

test("publication HTTP is explicitly inactive by default; strict body, active auth, uniform 404 and sanitized 409", async () => {
  await fixture(async (f) => {
    const row = await draft(f), normal = await appContext(f, false);
    try {
      assert.equal((await normal.app.inject({ method: "POST", url: `/motions/${row.id}/publish`, headers: await normal.headers(), payload: {} })).statusCode, 404);
      assert.equal((await normal.app.inject({ method: "GET", url: "/documentation/json" })).json().paths["/motions/{motionId}/publish"], undefined);
    } finally { await normal.app.close(); }
    const { app, headers } = await appContext(f);
    try {
      const request = { method: "POST" as const, url: `/motions/${row.id}/publish`, payload: {} };
      assert.equal((await app.inject(request)).statusCode, 401);
      for (const payload of [{ actorUserId: f.admin }, { status: "PUBLISHED" }, { organizationId: f.organization }, null, []]) {
        assert.equal((await app.inject({ ...request, headers: { ...await headers(), "content-type": "application/json" }, payload: JSON.stringify(payload) })).statusCode, 400);
      }
      for (const [id, actor] of [[row.id, f.owner], [randomUUID(), f.admin], [f.legacy, f.other]]) {
        const response = await app.inject({ ...request, url: `/motions/${id}/publish`, headers: await headers(actor!) });
        assert.equal(response.statusCode, 404); assert.deepEqual(response.json(), { detail: "The motion was not found." });
        assert.equal(response.headers["cache-control"], "no-store");
      }
      for (const id of [f.legacy, f.journalOnly]) assert.equal((await app.inject({ ...request, url: `/motions/${id}/publish`, headers: await headers() })).statusCode, 409);
      assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    } finally { await app.close(); }
  });
});

test("concurrent publication requests share one journal and notice set; empty audience is a valid marked replay", async () => {
  await fixture(async (f) => {
    const repository = createMotionPublicationRepository(f.database.prisma), row = await draft(f);
    const results = await Promise.all(Array.from({ length: 3 }, () => repository.publish(f.admin, row.id)));
    assert.ok(results.every((result) => result?.status === "PUBLISHED"));
    assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
    await f.database.prisma.membership.updateMany({ where: { organizationId: f.organization }, data: { validTo: new Date(0) } });
    const empty = await draft(f);
    assert.ok(await repository.publish(f.admin, empty.id)); assert.ok(await repository.publish(f.admin, empty.id));
    assert.deepEqual(await counts(f, empty.id), { status: "PUBLISHED", transitions: 1, notices: 0 });
  });
});

test("tenant preference, owner fallback, co-owners, multi-unit membership and inactive units match publication-time eligibility", async () => {
  await fixture(async (f) => {
    const second = randomUUID(), third = randomUUID();
    await f.database.prisma.unit.createMany({ data: [
      { id: second, organizationId: f.organization, number: "2" }, { id: third, organizationId: f.organization, number: "3" },
    ] });
    const fallback1 = randomUUID(), fallback2 = randomUUID();
    await f.database.prisma.membership.createMany({ data: [
      { id: fallback1, organizationId: f.organization, unitId: second, userId: f.owner, type: "OWNER" },
      { id: fallback2, organizationId: f.organization, unitId: second, userId: f.other, type: "OWNER" },
      { id: randomUUID(), organizationId: f.organization, unitId: third, userId: f.tenant, type: "TENANT" },
    ] });
    const repository = createMotionPublicationRepository(f.database.prisma);
    const owner = await draft(f), tenant = await draft(f, { voteType: "TENANT_VOTING" });
    await repository.publish(f.admin, owner.id); await repository.publish(f.admin, tenant.id);
    const audience = async (id: string) => (await f.pool.query<{ recipient_membership_id: string }>("SELECT recipient_membership_id FROM notifications WHERE publication_motion_id = $1 ORDER BY recipient_membership_id", [id])).rows.map((row) => row.recipient_membership_id);
    assert.deepEqual(await audience(owner.id), [f.ownerMembership, fallback1, fallback2].sort());
    assert.deepEqual(await audience(tenant.id), [f.tenantMembership, fallback1, fallback2].sort());
  });
});

test("journal or notice failure, invalid stored content and a sub-minimum precise window leave no partial publication", async () => {
  await fixture(async (f) => {
    const repository = createMotionPublicationRepository(f.database.prisma), row = await draft(f);
    for (const table of ["notifications", "motion_status_transitions"]) {
      await f.pool.query(`CREATE FUNCTION test_fail_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure' USING ERRCODE = '23514'; END $$;
        CREATE TRIGGER test_fail_publication BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION test_fail_publication();`);
      try { await assert.rejects(repository.publish(f.admin, row.id)); }
      finally { await f.pool.query(`DROP TRIGGER test_fail_publication ON ${table}; DROP FUNCTION test_fail_publication();`); }
      assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    }
    for (const data of [{ description: " " }, { passingThreshold: "0.50001" }]) {
      const invalid = await draft(f); await f.database.prisma.motion.update({ where: { id: invalid.id }, data });
      await assert.rejects(repository.publish(f.admin, invalid.id), MotionPublicationConflictError);
      assert.deepEqual(await counts(f, invalid.id), { status: "DRAFT", transitions: 0, notices: 0 });
    }
    const precise = await draft(f);
    const base = new Date(Date.now() + 3_600_000).toISOString();
    await f.pool.query("UPDATE motions SET opens_at = $2::timestamptz + interval '900 microseconds', closes_at = $2::timestamptz + interval '30 minutes 800 microseconds' WHERE id = $1", [precise.id, base]);
    await assert.rejects(repository.publish(f.admin, precise.id), MotionPublicationConflictError);
    assert.deepEqual(await counts(f, precise.id), { status: "DRAFT", transitions: 0, notices: 0 });
    assert.ok(await repository.publish(f.admin, row.id));
  });
});

test("the actual journal timestamp is authoritative even if opening crosses during the status trigger", async () => {
  await fixture(async (f) => {
    const repository = createMotionPublicationRepository(f.database.prisma), row = await draft(f);
    // BEFORE stamp: earlier stored-window validation passes, then opening is
    // crossed inside the actual SQL transition. This hook exists only in this DB.
    await f.pool.query(`CREATE FUNCTION test_cross_open() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      NEW.opens_at := clock_timestamp(); NEW.closes_at := NEW.opens_at + interval '30 minutes'; RETURN NEW; END $$;
      CREATE TRIGGER motions_q_test_cross_open BEFORE UPDATE ON motions FOR EACH ROW
      WHEN (NEW.status = 'PUBLISHED' AND OLD.status = 'DRAFT') EXECUTE FUNCTION test_cross_open();`);
    await assert.rejects(repository.publish(f.admin, row.id), MotionPublicationConflictError);
    assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: row.id } })).opensAt!.getTime(), row.opensAt!.getTime());
  });
});

test("deferred audience completeness prevents direct status-only publication; evidence and notices are immutable and same-motion", async () => {
  await fixture(async (f) => {
    const repository = createMotionPublicationRepository(f.database.prisma), row = await draft(f);
    const client = await f.pool.connect();
    try {
      await client.query("BEGIN"); await client.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
      await client.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [row.id]);
      await assert.rejects(client.query("COMMIT"));
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
    assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    await repository.publish(f.admin, row.id);
    const notice = (await f.pool.query("SELECT * FROM notifications WHERE publication_motion_id = $1", [row.id])).rows[0]!;
    await f.pool.query("UPDATE notifications SET read_at = clock_timestamp() WHERE id = $1", [notice.id]);
    await assert.rejects(f.pool.query("DELETE FROM notifications WHERE id = $1", [notice.id]));
    await assert.rejects(f.pool.query("UPDATE notifications SET payload = '{}' WHERE id = $1", [notice.id]));
    await assert.rejects(f.pool.query("UPDATE motion_status_transitions SET actor_user_id = NULL WHERE id = $1", [notice.publication_transition_id]));
    await assert.rejects(f.pool.query(`INSERT INTO notifications(id,type,recipient_membership_id,publication_motion_id,publication_transition_id)
      VALUES ($1,'MOTION_PUBLISHED',$2,$3,$4)`, [randomUUID(), f.ownerMembership, row.id, notice.publication_transition_id]));
    await assert.rejects(f.pool.query(`INSERT INTO notifications(id,type,recipient_membership_id,publication_motion_id,publication_transition_id)
      VALUES ($1,'MOTION_PUBLISHED',$2,$3,$4)`, [randomUUID(), f.ownerMembership, f.legacy, notice.publication_transition_id]));
    assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
  });
});

test("new non-DRAFT inserts fail; genuine legacy rows retain unknown fanout and can still freeze without new publication evidence", async () => {
  await fixture(async (f) => {
    for (const status of ["PUBLISHED", "OPEN", "IN_PROGRESS", "CANCELLED_BY_ADMIN"] as const) {
      await assert.rejects(f.database.prisma.motion.create({ data: { id: randomUUID(), ...fields(f.organization), status } }));
    }
    const journalOnly = (await f.pool.query("SELECT publication_format, publication_fence FROM motion_status_transitions WHERE motion_id = $1", [f.journalOnly])).rows[0]!;
    assert.equal(journalOnly.publication_format, null); assert.equal(journalOnly.publication_fence, null);
    const legacyNotice = (await f.pool.query("SELECT * FROM notifications WHERE type = 'LEGACY_TEST'")).rows[0]!;
    assert.equal(legacyNotice.title, "Retained legacy notice"); assert.deepEqual(legacyNotice.payload, { legacy: true });
    assert.equal(legacyNotice.publication_transition_id, null); assert.equal(legacyNotice.publication_motion_id, null);
    const legacy = await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.legacy } });
    await assert.rejects(f.database.prisma.motion.update({ where: { id: f.legacy }, data: { title: "Changed legacy content" } }));
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.legacy } })).title, legacy.title);
    await createMotionsRepository(f.database.prisma).freezeRosterAndEnqueueOpen({ motionId: f.legacy, frozenAt: new Date() });
    assert.equal(await f.database.prisma.motionRosterSnapshot.count({ where: { motionId: f.legacy } }), 1);
    assert.equal(await f.database.prisma.motionStatusTransition.count({ where: { motionId: f.legacy, previousStatus: "DRAFT", newStatus: "PUBLISHED" } }), 0);
  });
});

test("publication freezes content and preparation state while later lifecycle completion and actorless history remain usable", async () => {
  await fixture(async (f) => {
    const row = await draft(f), repository = createMotionPublicationRepository(f.database.prisma);
    await repository.publish(f.admin, row.id);
    for (const data of [{ title: "No" }, { closesAt: new Date() }, { status: "IN_PROGRESS" as const }, { status: "DRAFT" as const }]) {
      await assert.rejects(f.database.prisma.motion.update({ where: { id: row.id }, data }));
    }
    await f.database.prisma.motion.update({ where: { id: row.id }, data: { status: "OPEN" } });
    await assert.rejects(repository.publish(f.admin, row.id), MotionPublicationConflictError);
    const history = await f.database.prisma.motionStatusTransition.findMany({ where: { motionId: row.id }, orderBy: { id: "asc" } });
    assert.equal(history[0]!.actorUserId, f.admin); assert.equal(history[1]!.actorUserId, null);
    assert.equal((await counts(f, row.id)).notices, 1);
  });
});

test("future membership starts crossed during a lifecycle wait are locked and included at the journal time", async () => {
  await fixture(async (f) => {
    const row = await draft(f), starts = new Date(Date.now() + 300), membership = randomUUID();
    await f.database.prisma.membership.create({ data: { id: membership, organizationId: f.organization, unitId: f.unit, userId: f.other, type: "OWNER", validFrom: starts } });
    const blocker = await f.pool.connect(); let publishing: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [f.other]);
      publishing = createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id); void publishing.catch(() => {});
      await waitFor(f, "query LIKE '%FROM users%'");
      await delay(Math.max(0, starts.getTime() - Date.now() + 20));
      await blocker.query("COMMIT"); await publishing;
      const recipients = (await f.pool.query("SELECT recipient_membership_id FROM notifications WHERE publication_motion_id = $1 ORDER BY recipient_membership_id", [row.id])).rows.map((notice) => notice.recipient_membership_id);
      assert.deepEqual(recipients, [f.ownerMembership, membership].sort());
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await publishing?.catch(() => {}); blocker.release(); }
  });
});

test("publication rechecks revoked admin authority and enforces bounded waits", async () => {
  await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect(); let publishing: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM organization_admins WHERE user_id = $1 FOR UPDATE", [f.admin]);
      publishing = createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id); void publishing.catch(() => {});
      await waitFor(f, "query LIKE '%FROM organization_admins%'");
      await blocker.query("DELETE FROM organization_admins WHERE user_id = $1", [f.admin]); await blocker.query("COMMIT");
      assert.equal(await publishing, null); assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await publishing?.catch(() => {}); blocker.release(); }
  });
  await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM motions WHERE id = $1 FOR UPDATE", [row.id]);
      await assert.rejects(createMotionPublicationRepository(f.database.prisma, { lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 500 } }).publish(f.admin, row.id), UserLifecycleTimeoutError);
      assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    } finally { await blocker.query("ROLLBACK").catch(() => {}); blocker.release(); }
  });
});

test("real D11 erasure before publication excludes the recipient; after publication retains immutable notices", async () => {
  for (const order of ["erase-first", "publish-first"] as const) await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect(), pending: Promise<unknown>[] = [];
    const publish = () => createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id);
    const erase = () => createAuthRepository(f.database.prisma).eraseAccount({ userId: f.owner, passwordHash, eventId: randomUUID() });
    try {
      await blocker.query("BEGIN");
      await blocker.query(order === "erase-first" ? "SELECT id FROM users WHERE id = $1 FOR UPDATE" : "SELECT id FROM organization_admins WHERE user_id = $1 FOR UPDATE", [order === "erase-first" ? f.owner : f.admin]);
      const first = order === "erase-first" ? erase() : publish(); pending.push(first); void first.catch(() => {});
      await waitFor(f, order === "erase-first" ? "query LIKE '%FROM users%'" : "query LIKE '%FROM organization_admins%'");
      const second = order === "erase-first" ? publish() : erase(); pending.push(second); void second.catch(() => {});
      await waitFor(f, "query LIKE '%FROM users%'", order === "erase-first" ? 2 : 1);
      await blocker.query("COMMIT"); await Promise.all(pending);
      assert.equal((await counts(f, row.id)).notices, order === "erase-first" ? 0 : 1);
      if (order === "publish-first") await f.pool.query("UPDATE notifications SET read_at = clock_timestamp() WHERE publication_motion_id = $1", [row.id]);
      assert.ok(await publish());
      assert.equal((await counts(f, row.id)).notices, order === "erase-first" ? 0 : 1);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); }
  });
});

test("queued actor erasure prevents stale publication even after authority was initially available", async () => {
  await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect(), pending: Promise<unknown>[] = [];
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [f.admin]);
      const erasing = createAuthRepository(f.database.prisma).eraseAccount({ userId: f.admin, passwordHash, eventId: randomUUID() }); pending.push(erasing); void erasing.catch(() => {});
      await waitFor(f, "query LIKE '%FROM users%'");
      const publishing = createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id); pending.push(publishing); void publishing.catch(() => {});
      await waitFor(f, "query LIKE '%FROM users%'", 2);
      await blocker.query("COMMIT"); assertAccountErased(await erasing);
      await assert.rejects(publishing, InactiveUserError);
      assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); }
  });
});

test("PUBLISHED replay after the opening time preserves original notices despite later membership changes", async () => {
  await fixture(async (f) => {
    const opensAt = new Date(Date.now() + 500), row = await draft(f, { opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000) });
    const repository = createMotionPublicationRepository(f.database.prisma), first = await repository.publish(f.admin, row.id); assert.ok(first);
    await f.database.prisma.membership.create({ data: { id: randomUUID(), organizationId: f.organization, unitId: f.unit, userId: f.other, type: "OWNER", validFrom: new Date() } });
    await delay(Math.max(0, opensAt.getTime() - Date.now() + 20));
    assert.equal((await f.pool.query("SELECT opens_at < clock_timestamp() due FROM motions WHERE id = $1", [row.id])).rows[0]!.due, true);
    const replay = await repository.publish(f.admin, row.id); assert.ok(replay);
    assert.equal(replay.updatedAt!.getTime(), first.updatedAt!.getTime());
    assert.equal(replay.statusTransitions[0]!.changedAt.getTime(), first.statusTransitions[0]!.changedAt.getTime());
    assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
  });
});

test("real draft editing and publication serialize correctly in both motion-lock orders", async () => {
  for (const order of ["edit-first", "publish-first"] as const) await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect(), pending: Promise<unknown>[] = [];
    const edit = () => createMotionCatalogRepository(f.database.prisma).updateDraft(f.admin, row.id, { title: "Edited before publication" });
    const publish = () => createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id);
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [f.admin]);
      const first = order === "edit-first" ? edit() : publish(); pending.push(first); void first.catch(() => {});
      await waitFor(f, "query LIKE '%FROM users%'");
      const second = order === "edit-first" ? publish() : edit(); pending.push(second); void second.catch(() => {});
      await waitFor(f, "query LIKE '%FROM motions%'");
      await blocker.query("COMMIT"); await first;
      if (order === "publish-first") await assert.rejects(second, MotionDraftConflictError); else await second;
      assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: row.id } })).title, order === "edit-first" ? "Edited before publication" : row.title);
      assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); }
  });
});

test("supported membership assignment and publication serialize on the organisation boundary in both orders", async () => {
  for (const order of ["member-first", "publish-first"] as const) await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect(), pending: Promise<unknown>[] = [];
    const member = () => createMembershipsRepository(f.database.prisma).createMembership({
      actorUserId: f.admin, id: randomUUID(), userId: f.other, organizationId: f.organization,
      unitId: f.unit, type: "OWNER", validFrom: new Date(), validTo: null, createdAt: new Date(), updatedAt: new Date(),
    });
    const publish = () => createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id);
    try {
      await blocker.query("BEGIN");
      await blocker.query(order === "member-first" ? "SELECT id FROM users WHERE id = $1 FOR UPDATE" : "SELECT id FROM organization_admins WHERE user_id = $1 FOR UPDATE", [order === "member-first" ? f.other : f.admin]);
      const first = order === "member-first" ? member() : publish(); pending.push(first); void first.catch(() => {});
      await waitFor(f, order === "member-first" ? "query LIKE '%FROM users%'" : "query LIKE '%FROM organization_admins%'");
      const second = order === "member-first" ? publish() : member(); pending.push(second); void second.catch(() => {});
      await waitFor(f, order === "member-first" ? "query LIKE '%pg_advisory_xact_lock_shared%'" : "query LIKE '%pg_advisory_xact_lock(%'");
      await blocker.query("COMMIT"); await Promise.all(pending);
      assert.equal((await counts(f, row.id)).notices, order === "member-first" ? 2 : 1);
      await publish(); assert.equal((await counts(f, row.id)).notices, order === "member-first" ? 2 : 1);
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); }
  });
});

test("a real roster freeze queued behind publication sees its committed state without changing publication evidence", async () => {
  await fixture(async (f) => {
    const row = await draft(f), blocker = await f.pool.connect(), pending: Promise<unknown>[] = [];
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [f.admin]);
      const publishing = createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id); pending.push(publishing); void publishing.catch(() => {});
      await waitFor(f, "query LIKE '%FROM users%'");
      const freezing = createMotionsRepository(f.database.prisma).freezeRosterAndEnqueueOpen({ motionId: row.id, frozenAt: new Date() }); pending.push(freezing); void freezing.catch(() => {});
      await waitFor(f, "query LIKE '%FROM motions%'");
      assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: row.id } }), 0);
      await blocker.query("COMMIT"); await publishing; assert.equal(await freezing, "created");
      assert.equal(await f.database.prisma.motionCommand.count({ where: { motionId: row.id } }), 1);
      assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
    } finally { await blocker.query("ROLLBACK").catch(() => {}); await Promise.allSettled(pending); blocker.release(); }
  });
});

test("membership start equality is included and end equality excluded at the exact journal timestamp", async () => {
  await fixture(async (f) => {
    const row = await draft(f), membership = randomUUID();
    await f.database.prisma.membership.create({ data: { id: membership, organizationId: f.organization, unitId: f.unit, userId: f.other, type: "OWNER", validFrom: new Date(Date.now() + 60_000) } });
    // SQL-only predicate probe, not an unsupported concurrent membership writer.
    await f.pool.query(`CREATE FUNCTION test_membership_edges() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.new_status = 'PUBLISHED' THEN
        UPDATE memberships SET valid_from = NEW.changed_at WHERE id = '${membership}'::uuid;
        UPDATE memberships SET valid_to = NEW.changed_at WHERE id = '${f.ownerMembership}'::uuid;
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_membership_edges AFTER INSERT ON motion_status_transitions
      FOR EACH ROW EXECUTE FUNCTION test_membership_edges();`);
    await createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id);
    const recipients = (await f.pool.query("SELECT recipient_membership_id FROM notifications WHERE publication_motion_id = $1", [row.id])).rows;
    assert.deepEqual(recipients.map((notice) => notice.recipient_membership_id), [membership]);
  });
});

test("the construction fence resets on commit and rollback on the same connection", async () => {
  await fixture(async (f) => {
    const row = await draft(f), rolledBack = await draft(f), client = await f.pool.connect();
    try {
      await client.query("BEGIN"); await client.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
      await client.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [row.id]);
      const fence = (await client.query("SELECT current_setting('agora.motion_publication_fence') fence")).rows[0]!.fence;
      assert.match(fence, /^[0-9a-f-]{36}$/u);
      await client.query(`INSERT INTO notifications(id,recipient_membership_id,type,title,message,payload,created_at,publication_transition_id,publication_motion_id)
        SELECT gen_random_uuid(),r.membership_id,'MOTION_PUBLISHED','Motion published','A motion is available for reading.',
          jsonb_build_object('motionId',j.motion_id),j.changed_at,j.id,j.motion_id
        FROM motion_status_transitions j CROSS JOIN LATERAL publication_candidate.recipients(j.motion_id,j.changed_at) r
        WHERE j.motion_id = $1 AND j.publication_format = 1`, [row.id]);
      await client.query("COMMIT");
      assert.ok(!((await client.query("SELECT current_setting('agora.motion_publication_fence', true) fence")).rows[0]!.fence));
      await client.query("BEGIN"); await client.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
      await client.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [rolledBack.id]);
      assert.notEqual((await client.query("SELECT current_setting('agora.motion_publication_fence') fence")).rows[0]!.fence, fence);
      await client.query("ROLLBACK");
      assert.ok(!((await client.query("SELECT current_setting('agora.motion_publication_fence', true) fence")).rows[0]!.fence));
      assert.deepEqual(await counts(f, rolledBack.id), { status: "DRAFT", transitions: 0, notices: 0 });
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
  });
});

test("candidate upgrade DDL failure rolls back all schema, trigger-function and legacy-data changes", async () => {
  await fixture(async (f) => {
    const before = await schemaSnapshot(f.pool), legacy = await legacySnapshot(f);
    const client = await f.pool.connect();
    try {
      const sql = await publicationSql();
      // Fail at the very end, after replacement of the existing journal function.
      const failing = sql.replace("COMMIT;", "SELECT * FROM publication_candidate.deliberately_missing;\nCOMMIT;");
      assert.notEqual(failing, sql);
      await assert.rejects(client.query(failing), (error: unknown) => (error as { code: string }).code === "42P01");
      await client.query("ROLLBACK");
      assert.deepEqual(await schemaSnapshot(f.pool), before);
      assert.deepEqual(await legacySnapshot(f), legacy);
      assert.equal((await f.pool.query("SELECT to_regnamespace('publication_candidate') name")).rows[0]!.name, null);
      // An ordinary attributed journal write still works after function rollback.
      const row = await draft(f);
      await client.query("BEGIN");
      await client.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
      await client.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [row.id]);
      await client.query("COMMIT");
      assert.equal((await f.database.prisma.motionStatusTransition.findFirstOrThrow({ where: { motionId: row.id }, select: { actorUserId: true } })).actorUserId, f.admin);
      // A fresh attempt succeeds without a guard bypass or fabricated backfill.
      await client.query(sql);
      assert.ok(await createMotionPublicationRepository(f.database.prisma).publish(f.admin, (await draft(f)).id));
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
  }, false);
});

test("candidate upgrade lock timeout is bounded, leaves no partial schema and permits a clean retry", async () => {
  await fixture(async (f) => {
    const before = await schemaSnapshot(f.pool), legacy = await legacySnapshot(f);
    const blocker = await f.pool.connect(), migration = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("LOCK TABLE notifications IN ACCESS SHARE MODE");
      const started = Date.now();
      await assert.rejects(migration.query(await publicationSql()), (error: unknown) => (error as { code: string }).code === "55P03");
      assert.ok(Date.now() - started < 10_000, "three-second SQL lock budget must bound the wait");
      await migration.query("ROLLBACK");
      assert.deepEqual(await schemaSnapshot(f.pool), before);
      assert.deepEqual(await legacySnapshot(f), legacy);
      assert.equal((await f.pool.query("SELECT to_regnamespace('publication_candidate') name")).rows[0]!.name, null);
      await blocker.query("COMMIT");
      await migration.query(await publicationSql());
      assert.ok(await createMotionPublicationRepository(f.database.prisma).publish(f.admin, (await draft(f)).id));
    } finally {
      await blocker.query("ROLLBACK").catch(() => {}); await migration.query("ROLLBACK").catch(() => {});
      blocker.release(); migration.release();
    }
  }, false);
});

test("candidate upgrade waits for temporary contention and preserves legacy values without backfill", async () => {
  await fixture(async (f) => {
    const legacy = await legacySnapshot(f), blocker = await f.pool.connect(), migration = await f.pool.connect();
    let upgrading: Promise<unknown> | undefined;
    try {
      await blocker.query("BEGIN"); await blocker.query("LOCK TABLE notifications IN ACCESS SHARE MODE");
      upgrading = migration.query(await publicationSql()); void upgrading.catch(() => {});
      await waitFor(f, "query LIKE '%LOCK TABLE motions, motion_status_transitions, notifications%'");
      await blocker.query("COMMIT"); await upgrading;
      // Only additive nullable columns are allowed to differ on retained rows.
      const after = (await legacySnapshot(f)).map((row) => {
        const value = { ...row.value };
        for (const column of ["publication_format", "publication_fence", "publication_transition_id", "publication_motion_id"]) {
          if (column in value) { assert.equal(value[column], null); delete value[column]; }
        }
        return { ...row, value };
      });
      assert.deepEqual(after, legacy);
      assert.ok(await createMotionPublicationRepository(f.database.prisma).publish(f.admin, (await draft(f)).id));
    } finally {
      await blocker.query("ROLLBACK").catch(() => {}); await upgrading?.catch(() => {});
      await migration.query("ROLLBACK").catch(() => {}); blocker.release(); migration.release();
    }
  }, false);
});

test("publication migration preserves a populated journal/notice history and adds no invented publication evidence", async () => {
  await fixture(async (f) => {
    await f.pool.query(`INSERT INTO motions(id,organization_id,status,title,created_at,updated_at)
      SELECT gen_random_uuid(), $1, 'DRAFT', 'Legacy bulk', now(), now() FROM generate_series(1,1000)`, [f.organization]);
    await f.pool.query("UPDATE motions SET status = 'PUBLISHED' WHERE title = 'Legacy bulk'");
    await f.pool.query(`INSERT INTO notifications(id,recipient_membership_id,type,payload,created_at)
      SELECT gen_random_uuid(), $1, 'LEGACY_BULK', jsonb_build_object('ordinal', n), now()
      FROM generate_series(1,1000) n`, [f.ownerMembership]);
    async function history() {
      const result = await f.pool.query(`
        SELECT 'motions' kind, count(*)::integer count, md5(string_agg(to_jsonb(m)::text, ',' ORDER BY id)) digest FROM motions m
        UNION ALL SELECT 'journal', count(*)::integer,
          md5(string_agg((to_jsonb(j) - 'publication_format' - 'publication_fence')::text, ',' ORDER BY id)) FROM motion_status_transitions j
        UNION ALL SELECT 'notices', count(*)::integer,
          md5(string_agg((to_jsonb(n) - 'publication_transition_id' - 'publication_motion_id')::text, ',' ORDER BY id)) FROM notifications n
        ORDER BY 1`);
      return result.rows;
    }
    const before = await history();
    await f.pool.query(await publicationSql());
    assert.deepEqual(await history(), before);
    assert.equal((await f.pool.query("SELECT count(*)::integer count FROM motion_status_transitions WHERE publication_format IS NOT NULL OR publication_fence IS NOT NULL")).rows[0]!.count, 0);
    assert.equal((await f.pool.query("SELECT count(*)::integer count FROM notifications WHERE publication_transition_id IS NOT NULL OR publication_motion_id IS NOT NULL")).rows[0]!.count, 0);
    assert.ok(await createMotionPublicationRepository(f.database.prisma).publish(f.admin, (await draft(f)).id));
  }, false);
});

test("publication migration statement timeout rolls back late DDL and permits a clean retry", async () => {
  await fixture(async (f) => {
    const before = await schemaSnapshot(f.pool), legacy = await legacySnapshot(f);
    const client = await f.pool.connect();
    try {
      const sql = await publicationSql();
      const started = Date.now();
      await assert.rejects(client.query(sql.replace("COMMIT;", "SELECT pg_sleep(6);\nCOMMIT;")),
        (error: unknown) => (error as { code: string }).code === "57014");
      assert.ok(Date.now() - started < 10_000, "four-second SQL statement budget must bound late DDL work");
      await client.query("ROLLBACK");
      assert.deepEqual(await schemaSnapshot(f.pool), before);
      assert.deepEqual(await legacySnapshot(f), legacy);
      assert.equal((await f.pool.query("SELECT to_regnamespace('publication_candidate') name")).rows[0]!.name, null);
      await client.query(sql);
      assert.ok(await createMotionPublicationRepository(f.database.prisma).publish(f.admin, (await draft(f)).id));
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
  }, false);
});

test("schema review: legacy published content cannot escape I3 through a nullable status", async () => {
  await fixture(async (f) => {
    // This legacy motion has no DRAFT -> PUBLISHED journal row to keep I3 armed.
    await assert.rejects(f.pool.query("UPDATE motions SET status = NULL WHERE id = $1", [f.legacy]));
    assert.equal((await f.database.prisma.motion.findUniqueOrThrow({ where: { id: f.legacy } })).status, "PUBLISHED");
  });
});

test("schema review: linked tenure identity cannot redirect a retained personal notice", async () => {
  await fixture(async (f) => {
    const row = await draft(f);
    await createMotionPublicationRepository(f.database.prisma).publish(f.admin, row.id);
    await assert.rejects(f.pool.query("UPDATE memberships SET user_id = $2 WHERE id = $1", [f.ownerMembership, f.other]));
    await assert.rejects(f.pool.query("UPDATE memberships SET user_id = NULL WHERE id = $1", [f.ownerMembership]));
    const second = randomUUID();
    await f.database.prisma.unit.create({ data: { id: second, organizationId: f.organization, number: "2" } });
    await assert.rejects(f.pool.query("UPDATE memberships SET unit_id = $2 WHERE id = $1", [f.ownerMembership, second]));
    // Ending/changing a tenure is not transferring it. D11 uses this end-date path.
    await f.pool.query("UPDATE memberships SET valid_to = clock_timestamp(), type = 'TENANT' WHERE id = $1", [f.ownerMembership]);
    await f.pool.query("UPDATE notifications SET read_at = clock_timestamp() WHERE publication_motion_id = $1", [row.id]);
    assert.equal((await counts(f, row.id)).notices, 1);
  });
});

test("schema review: forcing deferred checks early cannot append an ineligible notice in the construction transaction", async () => {
  await fixture(async (f) => {
    const row = await draft(f), client = await f.pool.connect();
    try {
      await client.query("BEGIN"); await client.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
      await client.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [row.id]);
      const insert = `INSERT INTO notifications(id,recipient_membership_id,type,title,message,payload,created_at,publication_transition_id,publication_motion_id)
        SELECT gen_random_uuid(),$2::uuid,'MOTION_PUBLISHED','Motion published','A motion is available for reading.',
          jsonb_build_object('motionId',j.motion_id),j.changed_at,j.id,j.motion_id
        FROM motion_status_transitions j WHERE j.motion_id = $1 AND j.publication_format = 1`;
      await client.query(insert, [row.id, f.ownerMembership]);
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      // Same organisation and current construction fence, but not OWNER eligible.
      await assert.rejects(client.query(insert, [row.id, f.tenantMembership]));
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
    assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
  });
});

test("schema review: linked notice time and payload must match its canonical publication evidence", async () => {
  await fixture(async (f) => {
    const row = await draft(f), client = await f.pool.connect();
    try {
      for (const defect of ["time", "payload"]) {
        await client.query("BEGIN"); await client.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
        await client.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [row.id]);
        await assert.rejects(client.query(`INSERT INTO notifications(id,recipient_membership_id,type,payload,created_at,publication_transition_id,publication_motion_id)
          SELECT gen_random_uuid(),$2::uuid,'MOTION_PUBLISHED',
            CASE WHEN $3 = 'payload' THEN jsonb_build_object('motionId',$4::uuid) ELSE jsonb_build_object('motionId',j.motion_id) END,
            CASE WHEN $3 = 'time' THEN j.changed_at + interval '1 microsecond' ELSE j.changed_at END,j.id,j.motion_id
          FROM motion_status_transitions j WHERE j.motion_id = $1 AND j.publication_format = 1`, [row.id, f.ownerMembership, defect, f.legacy]));
        await client.query("ROLLBACK");
      }
    } finally { await client.query("ROLLBACK").catch(() => {}); client.release(); }
    assert.deepEqual(await counts(f, row.id), { status: "DRAFT", transitions: 0, notices: 0 });
  });
});

test("schema review: a concurrent tenure reassignment waits for notice construction and cannot transfer its recipient", async () => {
  await fixture(async (f) => {
    const row = await draft(f), publishing = await f.pool.connect(), updating = await f.pool.connect();
    let reassignment: Promise<unknown> | undefined;
    try {
      await publishing.query("BEGIN"); await publishing.query("SELECT set_config('agora.motion_status_actor', $1, true)", [f.admin]);
      await publishing.query("UPDATE motions SET status = 'PUBLISHED' WHERE id = $1", [row.id]);
      await publishing.query(`INSERT INTO notifications(id,recipient_membership_id,type,payload,created_at,publication_transition_id,publication_motion_id)
        SELECT gen_random_uuid(),$2::uuid,'MOTION_PUBLISHED',jsonb_build_object('motionId',j.motion_id),j.changed_at,j.id,j.motion_id
        FROM motion_status_transitions j WHERE j.motion_id = $1 AND j.publication_format = 1`, [row.id, f.ownerMembership]);
      reassignment = updating.query("UPDATE memberships SET user_id = $2 WHERE id = $1", [f.ownerMembership, f.other]);
      void reassignment.catch(() => {});
      await waitFor(f, "query LIKE 'UPDATE memberships SET user_id%'");
      await publishing.query("COMMIT"); await assert.rejects(reassignment);
      assert.equal((await f.database.prisma.membership.findUniqueOrThrow({ where: { id: f.ownerMembership } })).userId, f.owner);
      assert.deepEqual(await counts(f, row.id), { status: "PUBLISHED", transitions: 1, notices: 1 });
    } finally {
      await publishing.query("ROLLBACK").catch(() => {}); await reassignment?.catch(() => {});
      publishing.release(); updating.release();
    }
  });
});

test("schema review: legacy unlinked notice cannot be relabelled as a new publication notice", async () => {
  await fixture(async (f) => {
    await assert.rejects(f.pool.query("UPDATE notifications SET type = 'MOTION_PUBLISHED' WHERE type = 'LEGACY_TEST'"));
    assert.equal((await f.pool.query("SELECT count(*)::integer count FROM notifications WHERE type = 'LEGACY_TEST'")).rows[0]!.count, 1);
  });
});
