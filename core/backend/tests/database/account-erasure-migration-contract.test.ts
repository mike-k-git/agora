import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";

import { Pool } from "pg";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const parsedDatabaseUrl = new URL(databaseUrl);
const databaseName = decodeURIComponent(parsedDatabaseUrl.pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const adminUrl = new URL(parsedDatabaseUrl);
adminUrl.pathname = "/postgres";
const adminPool = new Pool({ connectionString: adminUrl.toString() });
const migrationsRoot = resolve(__dirname, "../../prisma/migrations");
const migrationNames = [
  "20260726150000_init",
  "20260730100000_harden_auth_persistence",
  "20260812170000_add_account_erasure_persistence",
] as const;

after(async () => {
  await adminPool.end();
});

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function loadMigration(name: (typeof migrationNames)[number]) {
  return readFile(resolve(migrationsRoot, name, "migration.sql"), "utf8");
}

function withMigrationLockTimeout(
  migration: string,
  lockTimeout: string,
): string {
  const defaultSetting = "SET LOCAL lock_timeout = '5s';";
  const occurrences = migration.split(defaultSetting).length - 1;
  assert.equal(occurrences, 1, "expected one migration lock timeout setting");
  return migration.replace(
    defaultSetting,
    `SET LOCAL lock_timeout = '${lockTimeout}';`,
  );
}

async function waitForMigrationLockRetry(
  pool: Pool,
  backendPid: number,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const activity = await pool.query<{
      state: string;
      waitEvent: string | null;
    }>(
      `SELECT state, wait_event AS "waitEvent"
       FROM pg_stat_activity
       WHERE pid = $1`,
      [backendPid],
    );
    const row = activity.rows[0];

    if (row?.state === "active" && row.waitEvent === "PgSleep") {
      return;
    }

    await delay(10);
  }

  throw new Error("Migration never retried its complete table lock set");
}

function isDatabaseInUse(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "55006"
  );
}

async function dropWhenDatabaseIsIdle(
  databaseName: string,
  quotedName: string,
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await adminPool.query(`DROP DATABASE IF EXISTS ${quotedName}`);
      return;
    } catch (error) {
      if (!isDatabaseInUse(error)) {
        throw error;
      }
    }

    await delay(10);
  }

  throw new Error(`Database ${databaseName} did not become idle before cleanup`);
}

async function withUpgradeDatabase(
  callback: (pool: Pool, migration: string) => Promise<void>,
): Promise<void> {
  const temporaryName = `agora_erasure_test_${randomUUID().replaceAll("-", "")}`;
  const temporaryUrl = new URL(parsedDatabaseUrl);
  temporaryUrl.pathname = `/${temporaryName}`;
  const quotedName = quoteIdentifier(temporaryName);
  await adminPool.query(`CREATE DATABASE ${quotedName}`);
  const pool = new Pool({ connectionString: temporaryUrl.toString(), max: 3 });

  try {
    await pool.query(await loadMigration(migrationNames[0]));
    await pool.query(await loadMigration(migrationNames[1]));
    await callback(pool, await loadMigration(migrationNames[2]));
  } finally {
    await pool.end();
    await dropWhenDatabaseIsIdle(temporaryName, quotedName);
  }
}

test("D11 migration normalizes every legacy email-null account", async () => {
  await withUpgradeDatabase(async (pool, migration) => {
    const updatedUserId = randomUUID();
    const createdUserId = randomUUID();
    const fallbackUserId = randomUUID();
    const activeUserId = randomUUID();
    const organizationId = randomUUID();
    const unitId = randomUUID();
    const updatedAt = new Date("2026-08-10T10:20:30.456789Z");
    const createdAt = new Date("2026-08-09T09:08:07.654321Z");
    const alreadyClosedAt = new Date("2026-08-11T11:11:11.111Z");
    const activeRefreshId = randomUUID();

    await pool.query(
      `INSERT INTO organizations (id, name) VALUES ($1, 'Upgrade fixture')`,
      [organizationId],
    );
    await pool.query(
      `INSERT INTO units (id, organization_id, number) VALUES ($1, $2, 'U1')`,
      [unitId, organizationId],
    );
    await pool.query(
      `INSERT INTO users
         (id, email, first_name, last_name, password_hash, oauth_provider,
          oauth_subject, totp_secret, created_at, updated_at)
       VALUES
         ($1, NULL, 'Legacy', 'Updated', 'hash-1', 'provider', 'subject-1',
          'totp-1', $2, $3),
         ($4, NULL, 'Legacy', 'Created', 'hash-2', 'provider', 'subject-2',
          'totp-2', $5, NULL),
         ($6, NULL, 'Legacy', 'Fallback', 'hash-3', 'provider', 'subject-3',
          'totp-3', NULL, NULL),
         ($7, 'active@example.com', 'Active', 'Resident', 'hash-4', NULL,
          NULL, NULL, $5, $3)`,
      [
        updatedUserId,
        createdAt,
        updatedAt,
        createdUserId,
        createdAt,
        fallbackUserId,
        activeUserId,
      ],
    );
    await pool.query(
      `INSERT INTO refresh_tokens
         (id, user_id, family_id, token_hash, expires_at, created_at)
       VALUES
         ($1, $2, $3, $4, $5, $6),
         ($7, $8, $9, $10, $5, $6)`,
      [
        randomUUID(),
        updatedUserId,
        randomUUID(),
        "a".repeat(64),
        new Date("2026-09-01T00:00:00.000Z"),
        createdAt,
        activeRefreshId,
        activeUserId,
        randomUUID(),
        "b".repeat(64),
      ],
    );
    await pool.query(
      `INSERT INTO organization_admins (id, user_id, organization_id)
       VALUES ($1, $2, $3), ($4, $5, $3)`,
      [randomUUID(), updatedUserId, organizationId, randomUUID(), activeUserId],
    );
    await pool.query(
      `INSERT INTO memberships
         (id, user_id, organization_id, unit_id, valid_to, updated_at)
       VALUES
         ($1, $2, $3, $4, NULL, NULL),
         ($5, $2, $3, $4, $6, $6),
         ($7, $8, $3, $4, NULL, NULL)`,
      [
        randomUUID(),
        updatedUserId,
        organizationId,
        unitId,
        randomUUID(),
        alreadyClosedAt,
        randomUUID(),
        activeUserId,
      ],
    );

    // The migration's fallback uses PostgreSQL's clock at millisecond
    // precision. Bracket it with that same clock, not the host's Date.now():
    // Docker's database clock can differ from the host even by just 1 ms.
    const sampleDatabaseClock = async (): Promise<number> => {
      const result = await pool.query<{ sampledAt: Date }>(
        `SELECT date_trunc('milliseconds', clock_timestamp()) AS "sampledAt"`,
      );
      return result.rows[0]!.sampledAt.getTime();
    };
    const beforeMigration = await sampleDatabaseClock();
    await pool.query(migration);
    const afterMigration = await sampleDatabaseClock();

    const users = await pool.query<{
      anonymizedAt: Date | null;
      email: string | null;
      firstName: string | null;
      id: string;
      passwordHash: string | null;
      updatedAt: Date | null;
    }>(
      `SELECT id,
              email,
              first_name AS "firstName",
              password_hash AS "passwordHash",
              anonymized_at AS "anonymizedAt",
              updated_at AS "updatedAt"
       FROM users
       ORDER BY id`,
    );
    const byId = new Map(users.rows.map((user) => [user.id, user]));
    const expectedUpdatedAt = new Date(
      Math.floor(updatedAt.getTime()),
    ).getTime();
    const expectedCreatedAt = new Date(
      Math.floor(createdAt.getTime()),
    ).getTime();
    assert.equal(byId.get(updatedUserId)?.anonymizedAt?.getTime(), expectedUpdatedAt);
    assert.equal(byId.get(createdUserId)?.anonymizedAt?.getTime(), expectedCreatedAt);
    const fallbackTimestamp = byId.get(fallbackUserId)?.anonymizedAt?.getTime();
    assert.notEqual(fallbackTimestamp, undefined);
    assert.equal(fallbackTimestamp! >= beforeMigration, true);
    assert.equal(fallbackTimestamp! <= afterMigration, true);

    for (const userId of [updatedUserId, createdUserId, fallbackUserId]) {
      const user = byId.get(userId);
      assert.equal(user?.email, null);
      assert.equal(user?.firstName, null);
      assert.equal(user?.passwordHash, null);
      assert.equal(user?.updatedAt?.getTime(), user?.anonymizedAt?.getTime());
    }
    assert.equal(byId.get(activeUserId)?.email, "active@example.com");
    assert.equal(byId.get(activeUserId)?.anonymizedAt, null);

    const refreshRows = await pool.query<{ id: string }>(
      "SELECT id FROM refresh_tokens ORDER BY id",
    );
    assert.deepEqual(refreshRows.rows.map((row) => row.id), [activeRefreshId]);
    const adminRows = await pool.query<{ userId: string }>(
      `SELECT user_id AS "userId" FROM organization_admins`,
    );
    assert.deepEqual(adminRows.rows.map((row) => row.userId), [activeUserId]);

    const memberships = await pool.query<{
      updatedAt: Date | null;
      userId: string;
      validTo: Date | null;
    }>(
      `SELECT user_id AS "userId",
              valid_to AS "validTo",
              updated_at AS "updatedAt"
       FROM memberships
       WHERE user_id = $1
       ORDER BY valid_to NULLS FIRST`,
      [updatedUserId],
    );
    assert.equal(memberships.rows.length, 2);
    assert.equal(
      memberships.rows.some(
        (row) => row.validTo?.getTime() === alreadyClosedAt.getTime(),
      ),
      true,
    );
    assert.equal(
      memberships.rows.some(
        (row) =>
          row.validTo?.getTime() === expectedUpdatedAt &&
          row.updatedAt?.getTime() === expectedUpdatedAt,
      ),
      true,
    );

    const events = await pool.query<{
      erasedAt: Date;
      schemaVersion: number;
      status: string;
      subjectId: string;
      type: string;
    }>(
      `SELECT events.type,
              events.schema_version AS "schemaVersion",
              events.subject_id AS "subjectId",
              events.erased_at AS "erasedAt",
              deliveries.status::text
       FROM account_erasure_events AS events
       JOIN account_erasure_deliveries AS deliveries
         ON deliveries.event_id = events.id
       ORDER BY events.subject_id`,
    );
    assert.equal(events.rows.length, 3);
    assert.equal(
      events.rows.every(
        (event) =>
          event.type === "core.account-erased.v1" &&
          event.schemaVersion === 1 &&
          event.status === "pending" &&
          event.erasedAt.getMilliseconds() ===
            (byId.get(event.subjectId)?.anonymizedAt?.getMilliseconds() ?? -1),
      ),
      true,
    );
  });
});

test("D11 migration failure rolls back schema and data normalization", async () => {
  await withUpgradeDatabase(async (pool, migration) => {
    const userId = randomUUID();
    const firstMembershipId = randomUUID();
    const secondMembershipId = randomUUID();
    const updatedAt = new Date("2026-08-10T10:20:30.000Z");
    await pool.query(
      `INSERT INTO users
         (id, email, first_name, password_hash, updated_at)
       VALUES ($1, NULL, 'Legacy', 'hash', $2)`,
      [userId, updatedAt],
    );
    await pool.query(
      `INSERT INTO memberships (id, user_id, valid_to)
       VALUES ($1, $3, NULL), ($2, $3, NULL)`,
      [firstMembershipId, secondMembershipId, userId],
    );
    await pool.query(
      `CREATE UNIQUE INDEX test_one_membership_update_per_user
       ON memberships (user_id, updated_at)`,
    );

    const migrationClient = await pool.connect();
    try {
      await assert.rejects(migrationClient.query(migration));
      await migrationClient.query("ROLLBACK");
    } finally {
      migrationClient.release();
    }

    const schemaColumn = await pool.query(
      `SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'users'
         AND column_name = 'anonymized_at'`,
    );
    assert.equal(schemaColumn.rowCount, 0);
    const user = await pool.query<{
      firstName: string | null;
      passwordHash: string | null;
      updatedAt: Date | null;
    }>(
      `SELECT first_name AS "firstName",
              password_hash AS "passwordHash",
              updated_at AS "updatedAt"
       FROM users
       WHERE id = $1`,
      [userId],
    );
    assert.deepEqual(user.rows[0], {
      firstName: "Legacy",
      passwordHash: "hash",
      updatedAt,
    });
    const memberships = await pool.query<{ updatedAt: Date | null }>(
      `SELECT updated_at AS "updatedAt"
       FROM memberships
       WHERE user_id = $1`,
      [userId],
    );
    assert.equal(memberships.rows.every((row) => row.updatedAt === null), true);
  });
});

test("D11 migration waits for temporary contention without deadlocking refresh-first work", async () => {
  await withUpgradeDatabase(async (pool, migration) => {
    const userId = randomUUID();
    const tokenHash = "e".repeat(64);
    const createdAt = new Date("2026-08-10T10:20:30.000Z");
    await pool.query(
      `INSERT INTO users (id, email, password_hash, created_at, updated_at)
       VALUES ($1, $2, 'hash', $3, $3)`,
      [userId, `lock-${userId}@example.com`, createdAt],
    );
    await pool.query(
      `INSERT INTO refresh_tokens
         (id, user_id, family_id, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        randomUUID(),
        userId,
        randomUUID(),
        tokenHash,
        new Date(createdAt.getTime() + 60_000),
        createdAt,
      ],
    );

    const lifecycleClient = await pool.connect();
    const migrationClient = await pool.connect();
    try {
      const migrationBackend = await migrationClient.query<{ pid: number }>(
        `SELECT pg_backend_pid()::integer AS pid`,
      );
      const migrationBackendPid = migrationBackend.rows[0]?.pid;
      assert.notEqual(migrationBackendPid, undefined);
      await lifecycleClient.query("BEGIN");
      await lifecycleClient.query(
        `SELECT user_id FROM refresh_tokens WHERE token_hash = $1`,
        [tokenHash],
      );
      // Bound the test if a regression retains a partial table lock and
      // deadlocks the refresh-first transaction below.
      await migrationClient.query(`SET statement_timeout = '2s'`);
      const migrationResult = migrationClient.query(migration);
      void migrationResult.catch(() => {});
      await waitForMigrationLockRetry(pool, migrationBackendPid!);
      await lifecycleClient.query(
        `SELECT id FROM users WHERE id = $1 FOR SHARE`,
        [userId],
      );
      await lifecycleClient.query(
        `UPDATE refresh_tokens SET revoked_at = $1 WHERE token_hash = $2`,
        [createdAt, tokenHash],
      );
      await lifecycleClient.query("COMMIT");

      await migrationResult;
      const applied = await pool.query(
        `SELECT 1
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'users'
           AND column_name = 'anonymized_at'`,
      );
      assert.equal(applied.rowCount, 1);
    } finally {
      await lifecycleClient.query("ROLLBACK").catch(() => {});
      await migrationClient.query("ROLLBACK").catch(() => {});
      lifecycleClient.release();
      migrationClient.release();
    }
  });
});

test("D11 migration lock timeout fails cleanly without partial schema or data changes", async () => {
  await withUpgradeDatabase(async (pool, migration) => {
    const userId = randomUUID();
    const refreshId = randomUUID();
    const membershipId = randomUUID();
    const createdAt = new Date("2026-08-10T10:20:30.000Z");
    await pool.query(
      `INSERT INTO users
         (id, email, first_name, password_hash, created_at, updated_at)
       VALUES ($1, NULL, 'Legacy', 'hash', $2, $2)`,
      [userId, createdAt],
    );
    await pool.query(
      `INSERT INTO refresh_tokens
         (id, user_id, family_id, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        refreshId,
        userId,
        randomUUID(),
        "f".repeat(64),
        new Date(createdAt.getTime() + 60_000),
        createdAt,
      ],
    );
    await pool.query(
      `INSERT INTO memberships (id, user_id, valid_to, updated_at)
       VALUES ($1, $2, NULL, NULL)`,
      [membershipId, userId],
    );

    const blockingClient = await pool.connect();
    const migrationClient = await pool.connect();
    try {
      await blockingClient.query("BEGIN");
      await blockingClient.query(
        `SELECT id FROM users WHERE id = $1 FOR SHARE`,
        [userId],
      );
      // Keep this test bounded even if the migration regresses to an
      // unbounded loop. The expected migration error occurs first at 250ms.
      await migrationClient.query(`SET statement_timeout = '1s'`);

      const boundedMigration = withMigrationLockTimeout(migration, "250ms");
      const migrationResult = migrationClient.query(boundedMigration);
      void migrationResult.catch(() => {});
      await assert.rejects(
        migrationResult,
        (error: unknown) =>
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "55P03" &&
          "message" in error &&
          typeof error.message === "string" &&
          error.message.includes("complete table lock set"),
      );
      await migrationClient.query("ROLLBACK");
      await blockingClient.query("ROLLBACK");

      const schemaArtifacts = await pool.query<{ count: number }>(
        `SELECT count(*)::integer AS count
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'users'
           AND column_name = 'anonymized_at'`,
      );
      assert.equal(schemaArtifacts.rows[0]?.count, 0);
      const erasureTables = await pool.query<{ count: number }>(
        `SELECT count(*)::integer AS count
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name IN (
             'account_erasure_events',
             'account_erasure_deliveries'
           )`,
      );
      assert.equal(erasureTables.rows[0]?.count, 0);

      const user = await pool.query<{
        firstName: string | null;
        passwordHash: string | null;
      }>(
        `SELECT first_name AS "firstName", password_hash AS "passwordHash"
         FROM users
         WHERE id = $1`,
        [userId],
      );
      assert.deepEqual(user.rows[0], {
        firstName: "Legacy",
        passwordHash: "hash",
      });
      assert.equal(
        await pool.query(`SELECT 1 FROM refresh_tokens WHERE id = $1`, [
          refreshId,
        ]).then((result) => result.rowCount),
        1,
      );
      const membership = await pool.query<{
        updatedAt: Date | null;
        validTo: Date | null;
      }>(
        `SELECT valid_to AS "validTo", updated_at AS "updatedAt"
         FROM memberships
         WHERE id = $1`,
        [membershipId],
      );
      assert.deepEqual(membership.rows[0], {
        validTo: null,
        updatedAt: null,
      });
    } finally {
      await migrationClient.query("ROLLBACK").catch(() => {});
      await blockingClient.query("ROLLBACK").catch(() => {});
      blockingClient.release();
      migrationClient.release();
    }
  });
});
