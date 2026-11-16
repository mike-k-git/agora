import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Pool } from "pg";

import { buildApp, type BuildAppOptions } from "../../src/app";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createAuthService } from "../../src/modules/auth/service";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import type { PasswordService } from "../../src/modules/auth/password";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { createPublicationTestDatabase, publicationDatabaseUrl } from "../helpers/publication-database";

async function fixture(run: (context: {
  database: Awaited<ReturnType<typeof createPublicationTestDatabase>>;
  repository: ReturnType<typeof createAuthRepository>;
  pool: Pool;
  userId: string;
}) => Promise<void>): Promise<void> {
  const database = await createPublicationTestDatabase();
  const pool = new Pool({ connectionString: publicationDatabaseUrl(database) });
  const userId = randomUUID();
  try {
    await database.prisma.user.create({ data: {
      id: userId, email: "profile@example.test", passwordHash: "synthetic-password-hash",
      firstName: "Original", lastName: "Name", updatedAt: new Date("2026-01-01T00:00:00Z"),
    } });
    await run({ database, pool, userId, repository: createAuthRepository(database.prisma) });
  } finally {
    await pool.end();
    await database.disconnect();
  }
}

// Observe actual row-lock waits, not elapsed sleeps, before releasing the blocker.
async function waitForWaiters(pool: Pool, count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await pool.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0",
    );
    if ((result.rows[0]?.count ?? 0) >= count) return;
    await delay(10);
  }
  throw new Error(`Expected ${count} blocked profile/lifecycle operations`);
}

async function holdUser(pool: Pool, userId: string) {
  const client = await pool.connect();
  await client.query("BEGIN");
  await client.query("SELECT id FROM users WHERE id = $1::uuid FOR UPDATE", [userId]);
  return async () => { try { await client.query("ROLLBACK"); } finally { client.release(); } };
}

test("self profile: only supplied columns change; a trimmed no-op does not write xmin or updatedAt", async () => {
  await fixture(async ({ database, repository, pool, userId }) => {
    const before = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const version = async () => (await pool.query("SELECT xmin::text AS version FROM users WHERE id = $1::uuid", [userId])).rows[0].version as string;
    const initialVersion = await version();
    const unchanged = await repository.updateNameParts(userId, { firstName: " Original " });
    assert.equal(unchanged?.lastName, "Name");
    assert.equal(await version(), initialVersion);
    const noOp = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.deepEqual(noOp, before);
    const saved = await repository.updateNameParts(userId, { lastName: " Changed " });
    assert.equal(saved?.firstName, "Original");
    assert.equal(saved?.lastName, "Changed");
    const after = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    assert.deepEqual({ ...after, lastName: before.lastName, updatedAt: before.updatedAt }, before);
    assert.notEqual(after.updatedAt?.getTime(), before.updatedAt?.getTime());
    assert.notEqual(await version(), initialVersion);
  });
});

test("self profile: queued disjoint edits both survive, and the last overlapping edit wins", async () => {
  await fixture(async ({ repository, pool, userId }) => {
    const release = await holdUser(pool, userId);
    const first = repository.updateNameParts(userId, { firstName: "First" });
    void first.catch(() => {});
    let second: ReturnType<typeof repository.updateNameParts> | undefined;
    try {
      await waitForWaiters(pool, 1);
      second = repository.updateNameParts(userId, { lastName: "Second" });
      void second.catch(() => {});
      await waitForWaiters(pool, 2);
    } finally { await release(); }
    await first;
    assert.deepEqual(await second, { id: userId, email: "profile@example.test", firstName: "First", lastName: "Second" });
    const releaseAgain = await holdUser(pool, userId);
    const earlier = repository.updateNameParts(userId, { firstName: "Earlier" });
    void earlier.catch(() => {});
    let later: ReturnType<typeof repository.updateNameParts> | undefined;
    try {
      await waitForWaiters(pool, 1);
      later = repository.updateNameParts(userId, { firstName: "Later" });
      void later.catch(() => {});
      await waitForWaiters(pool, 2);
    } finally { await releaseAgain(); }
    await earlier;
    assert.equal((await later)?.firstName, "Later");
    assert.equal((await repository.findPublicUserById(userId))?.lastName, "Second");
  });
});

for (const erasureFirst of [true, false]) {
  test(`self profile: real erasure ${erasureFirst ? "before" : "after"} a queued edit leaves no restored PII`, async () => {
    await fixture(async ({ database, repository, pool, userId }) => {
      const release = await holdUser(pool, userId);
      const erase = () => repository.eraseAccount({ userId, passwordHash: "synthetic-password-hash", eventId: randomUUID() });
      const edit = () => repository.updateNameParts(userId, { firstName: "Must not survive erasure" });
      const first = erasureFirst ? erase() : edit();
      void first.catch(() => {});
      let second: ReturnType<typeof erase> | ReturnType<typeof edit> | undefined;
      try {
        await waitForWaiters(pool, 1);
        second = erasureFirst ? edit() : erase();
        void second.catch(() => {});
        await waitForWaiters(pool, 2);
      } finally { await release(); }
      const firstResult = await first;
      const secondResult = await second;
      if (erasureFirst) {
        assert.equal(secondResult, null);
        assert.equal((firstResult as { kind: string }).kind, "erased");
      } else {
        assert.equal((firstResult as { firstName: string }).firstName, "Must not survive erasure");
        assert.equal((secondResult as { kind: string }).kind, "erased");
      }
      const erased = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
      assert.equal(erased.email, null);
      assert.equal(erased.firstName, null);
      assert.equal(erased.lastName, null);
      assert.equal(erased.passwordHash, null);
      assert.ok(erased.anonymizedAt instanceof Date);
      assert.equal(await repository.updateNameParts(userId, { lastName: "Also refused" }), null);
    });
  });
}

test("self profile: held lifecycle lock times out with a generic 503 and rolls back while still held", async () => {
  await fixture(async ({ database, pool, userId }) => {
    const repository = createAuthRepository(database.prisma, () => new Date(), { lockTimeoutMs: 40, statementTimeoutMs: 150 });
    const before = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const release = await holdUser(pool, userId);
    try {
      await assert.rejects(repository.updateNameParts(userId, { firstName: "Never committed" }), (error: unknown) => {
        assert.ok(error instanceof UserLifecycleTimeoutError);
        assert.equal(error.statusCode, 503);
        assert.ok(!error.message.includes("Never committed"));
        return true;
      });
      assert.deepEqual(await database.prisma.user.findUniqueOrThrow({ where: { id: userId } }), before);
    } finally { await release(); }
  });
});

test("self profile: persistence boundary independently rejects malformed patches and missing users", async () => {
  await fixture(async ({ repository, userId }) => {
    for (const patch of [{}, { firstName: undefined }, { firstName: " " }, { lastName: "\ud800" }, { firstName: "Valid", email: "unassigned@example.test" }]) {
      await assert.rejects(repository.updateNameParts(userId, patch));
    }
    assert.equal(await repository.updateNameParts(randomUUID(), { firstName: "Absent" }), null);
  });
});


test("self profile: sessions, organization rights and credential columns remain unchanged", async () => {
  await fixture(async ({ database, repository, userId }) => {
    const organizationId = randomUUID();
    await database.prisma.organization.create({ data: { id: organizationId, name: "Existing organization" } });
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId, organizationId } });
    const unitId = randomUUID();
    await database.prisma.unit.create({ data: { id: unitId, organizationId, number: "1" } });
    await database.prisma.membership.create({ data: { id: randomUUID(), userId, organizationId, unitId, type: "OWNER" } });
    await repository.createRefreshSession({ id: randomUUID(), familyId: randomUUID(), userId, tokenHash: "a".repeat(64), createdAt: new Date(), expiresAt: new Date("2027-01-01T00:00:00Z") });
    await database.prisma.user.update({ where: { id: userId }, data: { oauthProvider: "synthetic", oauthSubject: "synthetic-subject", totpSecret: "synthetic-secret" } });
    const snapshot = async () => ({
      user: await database.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      sessions: await database.prisma.refreshToken.findMany({ where: { userId } }),
      admins: await database.prisma.organizationAdmin.findMany({ where: { userId } }),
      memberships: await database.prisma.membership.findMany({ where: { userId } }),
    });
    const before = await snapshot();
    assert.equal((await repository.updateNameParts(userId, { firstName: "Changed" }))?.firstName, "Changed");
    const after = await snapshot();
    assert.deepEqual({ ...after, user: { ...after.user, firstName: before.user.firstName, updatedAt: before.user.updatedAt } }, before);
  });
});


test("self profile HTTP/database: readback preserves organization access, and erasure between auth and write returns 401", async () => {
  await fixture(async ({ database, repository, userId }) => {
    const tokens = createAccessTokenService(Buffer.alloc(32, 53));
    const unused = new Proxy({}, { get() { return async () => { throw new Error("Unexpected unrelated dependency call"); }; } });
    let eraseBeforeWrite = false;
    const service = createAuthService({
      repository: { ...repository, async updateNameParts(actor, patch) {
        if (eraseBeforeWrite) await repository.eraseAccount({ userId: actor, passwordHash: "synthetic-password-hash", eventId: randomUUID() });
        return repository.updateNameParts(actor, patch);
      } },
      accessTokens: tokens,
      passwords: unused as PasswordService,
      refreshCredentials: createRefreshCredentialService(),
    });
    const organizationId = randomUUID();
    await database.prisma.organization.create({ data: { id: organizationId, name: "Readback organization" } });
    await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), userId, organizationId } });
    const app = buildApp({
      auth: service, logger: false,
      database: unused as BuildAppOptions["database"],
      organizations: unused as BuildAppOptions["organizations"],
      invitations: unused as BuildAppOptions["invitations"],
      memberships: unused as BuildAppOptions["memberships"],
      organizationRequests: unused as BuildAppOptions["organizationRequests"],
    });
    try {
      const headers = { authorization: `Bearer ${await tokens.issue(userId)}` };
      const patch = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { firstName: " Saved " } });
      assert.equal(patch.statusCode, 200, patch.body);
      assert.equal(patch.json().firstName, "Saved");
      assert.equal(patch.json().lastName, "Name");
      assert.equal(patch.json().name, "Saved Name");
      assert.deepEqual(patch.json().organizations.map((organization: { organizationId: string }) => organization.organizationId), [organizationId]);
      const get = await app.inject({ method: "GET", url: "/auth/me", headers });
      assert.deepEqual(get.json(), patch.json());
      eraseBeforeWrite = true;
      const erased = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { firstName: "Must not restore" } });
      assert.equal(erased.statusCode, 401);
      assert.deepEqual(erased.json(), { detail: "Not authenticated." });
      assert.equal(erased.headers["cache-control"], "no-store");
      assert.match(String(erased.headers["www-authenticate"]), /invalid_token/u);
      const row = await database.prisma.user.findUniqueOrThrow({ where: { id: userId } });
      assert.equal(row.firstName, null);
      assert.equal(row.email, null);
    } finally { await app.close(); }
  });
});
