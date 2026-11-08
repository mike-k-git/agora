import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { test } from "node:test";
import { Pool } from "pg";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import type { PasswordService } from "../../src/modules/auth/password";
import { createMotionCatalogRepository } from "../../src/modules/motions/catalog-repository";
import { createMotionPublicationRepository } from "../../src/modules/motions/publication-repository";
import { createPublicationNotices } from "../../src/modules/notifications/publication-notices";
import { publicationNoticeRoutes } from "../../src/modules/notifications/routes";
import { decodeNoticeCursor, type PublicationNotice } from "../../src/modules/notifications/schema";
import { buildMotionCatalogTestApp } from "../helpers/motion-catalog-app";
import { createPublicationTestDatabase, publicationDatabaseUrl, publishFixtureMotion } from "../helpers/publication-database";

async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>, count = 2) {
  const f = await setup(count);
  try { await run(f); }
  finally { await f.app.close(); await f.pool.end(); await f.database.disconnect(); }
}
async function setup(count: number) {
  const database = await createPublicationTestDatabase();
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  const [owner, coOwner, admin, tenant, outsider] = Array.from({ length: 5 }, () => randomUUID());
  await database.prisma.user.createMany({ data: [owner!, coOwner!, admin!, tenant!, outsider!].map(id => ({ id, email: `${id}@example.test`, passwordHash: "synthetic-hash" })) });
  const organizations = [randomUUID(), randomUUID()];
  const memberships: string[] = [], units: string[] = [], motions: string[] = [];
  for (const organizationId of organizations) {
    await database.prisma.organization.create({ data: { id: organizationId, name: "Synthetic notification building" } });
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId: admin!, organizationId } });
  }
  for (let i = 0; i < count; i++) {
    const unitId = randomUUID(), membershipId = randomUUID(), organizationId = organizations[i % 2]!;
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: `${i}` } });
    await database.prisma.membership.create({ data: { id: membershipId, userId: owner!, organizationId, unitId, type: "OWNER" } });
    memberships.push(membershipId); units.push(unitId);
    if (i === 0) {
      await database.prisma.membership.createMany({ data: [
        { id: randomUUID(), userId: coOwner!, organizationId, unitId, type: "OWNER" },
        { id: randomUUID(), userId: tenant!, organizationId, unitId, type: "TENANT" },
      ] });
    }
  }
  for (const organizationId of organizations) {
    const motionId = randomUUID(); motions.push(motionId);
    await publishFixtureMotion(database, { motionId, organizationId, actorUserId: admin! });
  }
  const legacy = randomUUID();
  await database.prisma.notification.create({ data: { id: legacy, type: "LEGACY_TEST", recipientMembershipId: memberships[0]!, payload: { secret: "legacy-private-marker" } } });
  const tokens = createAccessTokenService(randomBytes(32));
  const auth = createAuthService({ repository: createAuthRepository(database.prisma), accessTokens: tokens,
    passwords: {} as PasswordService, refreshCredentials: createRefreshCredentialService() });
  const chunks: string[] = [];
  const app = buildMotionCatalogTestApp(auth, createMotionCatalogRepository(database.prisma), {
    database, logger: { level: "info", stream: new Writable({ write(chunk, _encoding, done) { chunks.push(String(chunk)); done(); } }) },
  });
  const notices = createPublicationNotices(database.prisma, { lockTimeoutMs: 50, statementTimeoutMs: 200 });
  app.register(publicationNoticeRoutes, { auth, notices });
  await app.ready();
  const headers = async (userId = owner!) => ({ authorization: `Bearer ${await tokens.issue(userId)}` });
  const list = async (userId = owner!, cursor?: string) => app.inject({ method: "GET", url: `/notifications${cursor ? `?cursor=${cursor}` : ""}`, headers: await headers(userId) });
  const read = async (id: string, userId = owner!) => app.inject({ method: "POST", url: "/notifications/read", headers: await headers(userId), payload: { notificationIds: [id] } });
  return { database, pool, app, auth, notices, owner: owner!, coOwner: coOwner!, admin: admin!, tenant: tenant!, outsider: outsider!, memberships, units, motions, organizations, legacy, headers, list, read, logs: () => chunks.join("") };
}
function privateResponse(response: { headers: Record<string, unknown> }) {
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert.equal(response.headers.vary, "Authorization");
}

test("notice HTTP: own per-membership items across organizations, co-owner independence and no broadcasts", async () => {
  await fixture(async f => {
    const response = await f.list(); assert.equal(response.statusCode, 200); privateResponse(response);
    const { items, nextCursor } = response.json<{ items: PublicationNotice[]; nextCursor: string | null }>();
    assert.equal(items.length, 2); assert.equal(nextCursor, null);
    assert.deepEqual(new Set(items.map(n => n.membershipId)), new Set(f.memberships));
    assert.deepEqual(new Set(items.map(n => n.unitId)), new Set(f.units));
    assert.deepEqual(new Set(items.map(n => n.organizationId)), new Set(f.organizations));
    for (const row of items) {
      assert.deepEqual(Object.keys(row).sort(), ["id", "type", "motionId", "motionTitle", "membershipId", "organizationId", "unitId", "createdAt", "readAt"].sort());
      assert.equal(row.motionTitle, "Compatibility fixture");
      assert.equal(row.type, "MOTION_PUBLISHED"); assert.equal(row.readAt, null);
    }
    const own = items.find(n => n.unitId === f.units[0])!;
    const co = (await f.list(f.coOwner)).json<{ items: PublicationNotice[] }>().items;
    assert.equal(co.length, 1); assert.notEqual(co[0]!.id, own.id);
    for (const actor of [f.admin, f.tenant, f.outsider]) assert.deepEqual((await f.list(actor)).json(), { items: [], nextCursor: null });
    const before = (await f.pool.query("SELECT to_jsonb(n)-'read_at' row FROM notifications n ORDER BY id")).rows;
    const updates = await Promise.all([f.read(own.id), f.read(own.id)]);
    for (const updated of updates) { assert.equal(updated.statusCode, 204); assert.equal(updated.body, ""); privateResponse(updated); }
    const first = (await f.list()).json<{ items: PublicationNotice[] }>().items.find(n => n.id === own.id)!;
    assert.match(first.readAt!, /\.\d{6}Z$/u);
    assert.equal((await f.read(own.id)).statusCode, 204);
    assert.equal((await f.list()).json<{ items: PublicationNotice[] }>().items.find(n => n.id === own.id)!.readAt, first.readAt);
    assert.equal((await f.list(f.coOwner)).json<{ items: PublicationNotice[] }>().items[0]!.readAt, null);
    assert.equal((await f.list()).json<{ items: PublicationNotice[] }>().items.filter(n => n.readAt === null).length, 1);
    assert.deepEqual((await f.pool.query("SELECT to_jsonb(n)-'read_at' row FROM notifications n ORDER BY id")).rows, before);
    for (const id of [co[0]!.id, f.legacy, randomUUID()]) {
      const refused = await f.read(id); assert.equal(refused.statusCode, 404); privateResponse(refused);
      assert.deepEqual(refused.json(), { detail: "The notification was not found." });
    }
    const logs = f.logs();
    for (const secret of [...f.memberships, ...f.motions, ...f.units, f.owner, own.id, "legacy-private-marker"]) assert.ok(!logs.includes(secret), secret);
  });
});

test("notice pagination: tied native publication timestamps, exact cursor and no duplicate/missing memberships", async () => {
  await fixture(async f => {
    const first = await f.list(); assert.equal(first.statusCode, 200);
    const a = first.json<{ items: PublicationNotice[]; nextCursor: string }>();
    assert.equal(a.items.length, 50); assert.ok(a.nextCursor);
    const position = decodeNoticeCursor(a.nextCursor, f.owner);
    assert.deepEqual(position, { at: a.items.at(-1)!.createdAt, id: a.items.at(-1)!.id });
    const expected = (await f.pool.query<{ id: string; at: string }>(`SELECT n.id, to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') at
      FROM notifications n JOIN memberships m ON m.id=n.recipient_membership_id
      WHERE m.user_id=$1 AND n.publication_transition_id IS NOT NULL ORDER BY n.created_at DESC,n.id DESC`, [f.owner])).rows;
    assert.equal(position.at, expected[49]!.at);
    const b = (await f.list(f.owner, a.nextCursor)).json<{ items: PublicationNotice[]; nextCursor: null }>();
    assert.equal(b.items.length, 1); assert.equal(b.nextCursor, null);
    assert.deepEqual([...a.items, ...b.items].map(n => n.id), expected.map(n => n.id));
    assert.equal((await f.list(f.coOwner, a.nextCursor)).statusCode, 400);
  }, 51);
});

test("notice candidate history policy: ended tenure retains its own notice; replacement receives none", async () => {
  await fixture(async f => {
    await f.pool.query("UPDATE memberships SET valid_to=clock_timestamp()-interval '1 second' WHERE id=$1", [f.memberships[0]]);
    await f.database.prisma.membership.create({ data: { id: randomUUID(), userId: f.outsider, organizationId: f.organizations[0]!, unitId: f.units[0]!, type: "OWNER" } });
    const history = (await f.list()).json<{ items: PublicationNotice[] }>().items;
    assert.equal(history.length, 2);
    assert.ok(history.every(n => n.motionTitle === "Compatibility fixture"));
    await assert.rejects(f.pool.query("UPDATE motions SET title='Changed after publication' WHERE id=$1", [history[0]!.motionId]));
    assert.deepEqual((await f.list(f.outsider)).json(), { items: [], nextCursor: null });
    const notice = (await f.list()).json<{ items: PublicationNotice[] }>().items[0]!;
    assert.equal((await f.read(notice.id)).statusCode, 204);
  });
});

test("notice HTTP: authentication, strict input and private errors; null mark-all is unavailable", async () => {
  await fixture(async f => {
    const unauthenticated = await f.app.inject({ method: "GET", url: "/notifications" });
    assert.equal(unauthenticated.statusCode, 401); privateResponse(unauthenticated);
    for (const payload of [{}, { notificationId: randomUUID() }, { notificationIds: null }, { notificationIds: [] }, { notificationIds: ["bad"] }, { notificationIds: Array.from({ length: 51 }, () => randomUUID()) }, { notificationIds: [randomUUID()], userId: f.owner }]) {
      const response = await f.app.inject({ method: "POST", url: "/notifications/read", headers: await f.headers(), payload });
      assert.equal(response.statusCode, 400); privateResponse(response);
    }
    for (const url of ["/notifications?userId=" + f.outsider, "/notifications?cursor=bad", "/notifications?limit=1000"]) {
      const response = await f.app.inject({ method: "GET", url, headers: await f.headers() });
      assert.equal(response.statusCode, 400); privateResponse(response);
    }
    const getBody = await f.app.inject({ method: "GET", url: "/notifications", headers: await f.headers(), payload: {} });
    assert.equal(getBody.statusCode, 400); privateResponse(getBody);
    const queryWrite = await f.app.inject({ method: "POST", url: "/notifications/read?all=true", headers: await f.headers(), payload: { notificationIds: [randomUUID()] } });
    assert.equal(queryWrite.statusCode, 400); privateResponse(queryWrite);
  });
});

test("notice lifecycle: erasure and actor lock contention prevent list/read; retained rows stay immutable", async () => {
  await fixture(async f => {
    const notice = (await f.list()).json<{ items: PublicationNotice[] }>().items[0]!;
    const blocker = await f.pool.connect();
    try {
      await blocker.query("BEGIN"); await blocker.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [f.owner]);
      const responses = await Promise.all([f.list(), f.read(notice.id)]);
      for (const response of responses) { assert.equal(response.statusCode, 503); privateResponse(response); }
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    assert.equal((await f.pool.query("SELECT read_at FROM notifications WHERE id=$1", [notice.id])).rows[0]!.read_at, null);
    const recipients = (await f.pool.query("SELECT id,recipient_membership_id FROM notifications ORDER BY id")).rows;
    // Real erasure ends tenures and clears read timing; recipient memberships are retained.
    const erased = await createAuthRepository(f.database.prisma).eraseAccount({ userId: f.owner, passwordHash: "synthetic-hash", eventId: randomUUID() });
    assert.notEqual(erased, "not-authorized");
    assert.deepEqual((await f.pool.query("SELECT id,recipient_membership_id FROM notifications ORDER BY id")).rows, recipients);
    await assert.rejects(f.notices.list(f.owner), { statusCode: 401 });
    await assert.rejects(f.notices.markRead(f.owner, [notice.id]), { statusCode: 401 });
    assert.equal((await f.pool.query("SELECT count(*)::integer count FROM notifications WHERE id=$1", [notice.id])).rows[0]!.count, 1);
    const response = await f.list(); assert.equal(response.statusCode, 401); privateResponse(response);
  });
});


for (const operation of ["list", "read"] as const) {
  test(`notice lifecycle: ${operation} refuses erasure committed after the authentication read`, async () => {
    await fixture(async f => {
      const notice = (await f.list()).json<{ items: PublicationNotice[] }>().items[0]!;
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const original = f.auth.getCurrentUser.bind(f.auth);
      f.auth.getCurrentUser = async (userId) => {
        const stale = await original(userId);
        if (userId === f.owner) { entered.resolve(); await release.promise; }
        return stale;
      };
      const pending = operation === "list" ? f.list() : f.read(notice.id);
      await entered.promise;
      try {
        const result = await createAuthRepository(f.database.prisma).eraseAccount({ userId: f.owner, passwordHash: "synthetic-hash", eventId: randomUUID() });
        assert.notEqual(result, "not-authorized");
      } finally { release.resolve(); }
      const response = await pending;
      assert.equal(response.statusCode, 401); privateResponse(response);
      assert.match(String(response.headers["www-authenticate"]), /invalid_token/u);
      assert.equal((await f.pool.query("SELECT read_at FROM notifications WHERE id=$1", [notice.id])).rows[0]!.read_at, null);
    });
  });
}

test("notice batch: a foreign, missing or legacy ID refuses the whole explicit set without changing owned rows", async () => {
  await fixture(async f => {
    const own = (await f.list()).json<{ items: PublicationNotice[] }>().items;
    const foreign = (await f.list(f.coOwner)).json<{ items: PublicationNotice[] }>().items[0]!.id;
    const before = (await f.pool.query("SELECT to_jsonb(n) row FROM notifications n ORDER BY id")).rows;
    for (const unavailable of [foreign, randomUUID(), f.legacy]) {
      const response = await f.app.inject({ method: "POST", url: "/notifications/read", headers: await f.headers(), payload: { notificationIds: [own[0]!.id, unavailable, own[1]!.id] } });
      assert.equal(response.statusCode, 404); privateResponse(response);
      assert.deepEqual(response.json(), { detail: "The notification was not found." });
      assert.deepEqual((await f.pool.query("SELECT to_jsonb(n) row FROM notifications n ORDER BY id")).rows, before);
    }
  });
});

test("notice batch: reversed overlapping sets serialize, deduplicate IDs and preserve first read times", async () => {
  await fixture(async f => {
    const ids = (await f.list()).json<{ items: PublicationNotice[] }>().items.map(n => n.id);
    const send = async (notificationIds: string[]) => f.app.inject({ method: "POST", url: "/notifications/read", headers: await f.headers(), payload: { notificationIds } });
    for (const response of await Promise.all([send(ids), send([...ids].reverse())])) {
      assert.equal(response.statusCode, 204); privateResponse(response);
    }
    const before = (await f.pool.query("SELECT id,read_at::text FROM notifications ORDER BY id")).rows;
    assert.equal((await send([ids[0]!.toUpperCase(), ids[0]!, ids[1]!])).statusCode, 204);
    assert.deepEqual((await f.pool.query("SELECT id,read_at::text FROM notifications ORDER BY id")).rows, before);
    assert.ok((await f.list()).json<{ items: PublicationNotice[] }>().items.every(n => n.readAt !== null));
    assert.equal((await f.list(f.coOwner)).json<{ items: PublicationNotice[] }>().items[0]!.readAt, null);
  });
});

test("notice batch: 50 displayed IDs can be marked without reading unseen or newly published notices", async () => {
  await fixture(async f => {
    const loaded = (await f.list()).json<{ items: PublicationNotice[] }>().items.map(n => n.id);
    assert.equal(loaded.length, 50);
    const laterMotion = randomUUID();
    await publishFixtureMotion(f.database, { motionId: laterMotion, organizationId: f.organizations[0]!, actorUserId: f.admin });
    const response = await f.app.inject({ method: "POST", url: "/notifications/read", headers: await f.headers(), payload: { notificationIds: loaded } });
    assert.equal(response.statusCode, 204); privateResponse(response);
    const rows = (await f.pool.query<{ id: string; read: boolean }>(`SELECT n.id,n.read_at IS NOT NULL read FROM notifications n JOIN memberships m ON m.id=n.recipient_membership_id
      WHERE m.user_id=$1 AND n.publication_transition_id IS NOT NULL`, [f.owner])).rows;
    const expected = new Set(loaded);
    for (const row of rows) assert.equal(row.read, expected.has(row.id));
    assert.ok(rows.length > loaded.length);
  }, 51);
});


test("notice title comes from each immutable published motion, including ended-tenure history", async () => {
  await fixture(async f => {
    const opensAt = new Date(Date.now() + 3_600_000);
    const title = "Roof repairs — choose the resident's proposal";
    const draft = await createMotionCatalogRepository(f.database.prisma).createDraft(f.admin, {
      organizationId: f.organizations[0]!, title, description: "YES approves; NO keeps the current situation.",
      voteType: "OWNER_VOTING", quorumThreshold: "0.5000", passingThreshold: "0.5000",
      opensAt, closesAt: new Date(opensAt.getTime() + 1_800_000),
    });
    assert.ok(draft);
    await createMotionPublicationRepository(f.database.prisma).publish(f.admin, draft.id);
    await f.pool.query("UPDATE memberships SET valid_to=clock_timestamp()-interval '1 second' WHERE id=$1", [f.memberships[0]]);
    const response = await f.list(); assert.equal(response.statusCode, 200);
    const rows = response.json<{ items: PublicationNotice[] }>().items;
    assert.equal(rows.find(n => n.motionId === draft.id)!.motionTitle, title);
    assert.ok(rows.filter(n => n.motionId !== draft.id).every(n => n.motionTitle === "Compatibility fixture"));
    await assert.rejects(f.pool.query("UPDATE motions SET title='Replacement' WHERE id=$1", [draft.id]));
  });
});
