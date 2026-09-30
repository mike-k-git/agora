import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { getPostgresErrorCode } from "../../src/database/errors";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX } from "../../src/modules/memberships/coordination";
import {
  createMotionsRepository,
  InvalidFrozenRosterError,
} from "../../src/modules/motions/repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const testDatabaseUrl = databaseUrl;
const databaseName = decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const FROZEN_AT = new Date("2026-09-28T10:00:00.000Z");
const MOTION_SNAPSHOT_PAUSE_LOCK = 92_426_012;

async function waitForBlockedBackend(
  database: DatabaseClient,
  blockingBackendPid: number,
): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await database.prisma.$queryRaw<Array<{ pid: number }>>`
      SELECT pid::integer
      FROM pg_stat_activity
      WHERE ${blockingBackendPid} = ANY(pg_blocking_pids(pid))
      ORDER BY pid
      LIMIT 1
    `;
    if (rows[0] !== undefined) return rows[0].pid;
    await delay(10);
  }
  throw new Error(`Expected work blocked by backend ${blockingBackendPid}`);
}

async function installSnapshotPauseTrigger(database: DatabaseClient): Promise<void> {
  await database.prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION test_pause_motion_snapshot()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(${MOTION_SNAPSHOT_PAUSE_LOCK});
      RETURN NEW;
    END;
    $$
  `);
  await database.prisma.$executeRawUnsafe(`
    CREATE TRIGGER test_pause_motion_snapshot
    BEFORE INSERT ON motion_roster_snapshots
    FOR EACH ROW
    EXECUTE FUNCTION test_pause_motion_snapshot()
  `);
}

async function removeSnapshotPauseTrigger(database: DatabaseClient): Promise<void> {
  await database.prisma.$executeRawUnsafe(
    "DROP TRIGGER IF EXISTS test_pause_motion_snapshot ON motion_roster_snapshots",
  );
  await database.prisma.$executeRawUnsafe(
    "DROP FUNCTION IF EXISTS test_pause_motion_snapshot()",
  );
}

interface MotionFixture {
  database: DatabaseClient;
  motionId: string;
  organizationId: string;
  otherOrganizationId: string;
  unitIds: string[];
  userIds: string[];
}

async function createFixture(
  voteType: "OWNER_VOTING" | "TENANT_VOTING" = "OWNER_VOTING",
): Promise<MotionFixture> {
  const database = createDatabaseClient(testDatabaseUrl);
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const motionId = randomUUID();
  const unitIds = Array.from({ length: 5 }, () => randomUUID());
  const userIds = Array.from({ length: 8 }, () => randomUUID());

  await database.prisma.organization.createMany({
    data: [
      { id: organizationId, name: "Frozen roster fixture" },
      { id: otherOrganizationId, name: "Other organization" },
    ],
  });
  await database.prisma.unit.createMany({
    data: unitIds.map((id, index) => ({
      id,
      organizationId: index === unitIds.length - 1 ? otherOrganizationId : organizationId,
      number: `R${index + 1}`,
    })),
  });
  await database.prisma.user.createMany({
    data: userIds.map((id, index) => ({
      id,
      email: `roster-${index}-${id}@example.com`,
    })),
  });
  await database.prisma.motion.create({
    data: {
      id: motionId,
      organizationId,
      title: "Persistence contract",
      status: "PUBLISHED",
      voteType,
      passingThreshold: "0.5000",
      quorumThreshold: "0.5000",
    },
  });

  return {
    database,
    motionId,
    organizationId,
    otherOrganizationId,
    unitIds,
    userIds,
  };
}

async function addMembership(
  fixture: MotionFixture,
  options: {
    organizationId?: string;
    type: "OWNER" | "TENANT";
    unitId: string;
    userId: string;
    validFrom?: Date | null;
    validTo?: Date | null;
  },
): Promise<string> {
  const id = randomUUID();
  await fixture.database.prisma.membership.create({
    data: {
      id,
      organizationId: options.organizationId ?? fixture.organizationId,
      unitId: options.unitId,
      userId: options.userId,
      type: options.type,
      validFrom:
        options.validFrom === undefined
          ? new Date("2026-01-01T00:00:00.000Z")
          : options.validFrom,
      validTo: options.validTo ?? null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  });
  return id;
}

async function readRoster(fixture: MotionFixture) {
  const snapshot =
    await fixture.database.prisma.motionRosterSnapshot.findUniqueOrThrow({
      where: { motionId: fixture.motionId },
      include: {
        units: {
          orderBy: { unitId: "asc" },
          include: { authorizations: { orderBy: { userId: "asc" } } },
        },
      },
    });
  return {
    passingThreshold: snapshot.passingThreshold.toFixed(4),
    quorumThreshold: snapshot.quorumThreshold.toFixed(4),
    units: snapshot.units.map((unit) => ({
      unitId: unit.unitId,
      weight: unit.weight.toFixed(4),
      userIds: unit.authorizations.map(({ userId }) => userId),
    })),
  };
}

async function deleteFixture(fixture: MotionFixture): Promise<void> {
  const { database, motionId, organizationId, otherOrganizationId, userIds } = fixture;
  try {
    await database.prisma.$executeRawUnsafe(
      'ALTER TABLE motion_commands DISABLE TRIGGER motion_commands_immutable',
    );
    await database.prisma.$executeRawUnsafe(
      "ALTER TABLE motion_roster_authorizations DISABLE TRIGGER motion_roster_authorizations_immutable",
    );
    await database.prisma.$executeRawUnsafe(
      "ALTER TABLE motion_roster_units DISABLE TRIGGER motion_roster_units_immutable",
    );
    await database.prisma.$executeRawUnsafe(
      "ALTER TABLE motion_roster_snapshots DISABLE TRIGGER motion_roster_snapshots_immutable",
    );
    await database.prisma.motionCommand.deleteMany({ where: { motionId } });
    await database.prisma.motionRosterAuthorization.deleteMany({
      where: { rosterUnit: { motionId } },
    });
    await database.prisma.motionRosterUnit.deleteMany({ where: { motionId } });
    await database.prisma.motionRosterSnapshot.deleteMany({ where: { motionId } });
  } finally {
    await database.prisma.$executeRawUnsafe(
      'ALTER TABLE motion_commands ENABLE TRIGGER motion_commands_immutable',
    );
    await database.prisma.$executeRawUnsafe(
      "ALTER TABLE motion_roster_authorizations ENABLE TRIGGER motion_roster_authorizations_immutable",
    );
    await database.prisma.$executeRawUnsafe(
      "ALTER TABLE motion_roster_units ENABLE TRIGGER motion_roster_units_immutable",
    );
    await database.prisma.$executeRawUnsafe(
      "ALTER TABLE motion_roster_snapshots ENABLE TRIGGER motion_roster_snapshots_immutable",
    );
  }
  await database.prisma.membership.deleteMany({
    where: { organizationId: { in: [organizationId, otherOrganizationId] } },
  });
  await database.prisma.motion.deleteMany({ where: { id: motionId } });
  await database.prisma.unit.deleteMany({
    where: { organizationId: { in: [organizationId, otherOrganizationId] } },
  });
  await database.prisma.organization.deleteMany({
    where: { id: { in: [organizationId, otherOrganizationId] } },
  });
  await database.prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await database.disconnect();
}

test("owner voting freezes active owners once per active unit", async () => {
  const fixture = await createFixture("OWNER_VOTING");
  const repository = createMotionsRepository(fixture.database.prisma);
  const [unitA, unitB, tenantOnly, ended, otherUnit] = fixture.unitIds;
  const [
    ownerA,
    coOwnerA,
    tenantA,
    ownerB,
    tenantOnlyUser,
    endedOwner,
    otherOwner,
    futureOwner,
  ] = fixture.userIds;

  try {
    await addMembership(fixture, { type: "OWNER", unitId: unitA!, userId: ownerA! });
    await addMembership(fixture, { type: "OWNER", unitId: unitA!, userId: coOwnerA! });
    await addMembership(fixture, { type: "TENANT", unitId: unitA!, userId: tenantA! });
    await addMembership(fixture, {
      type: "OWNER",
      unitId: unitB!,
      userId: ownerB!,
      validTo: new Date(FROZEN_AT.getTime() + 1),
    });
    await addMembership(fixture, {
      type: "TENANT",
      unitId: tenantOnly!,
      userId: tenantOnlyUser!,
    });
    await addMembership(fixture, {
      type: "OWNER",
      unitId: tenantOnly!,
      userId: futureOwner!,
      validFrom: new Date(FROZEN_AT.getTime() + 1),
    });
    await addMembership(fixture, {
      type: "OWNER",
      unitId: ended!,
      userId: endedOwner!,
      validTo: FROZEN_AT,
    });
    await addMembership(fixture, {
      organizationId: fixture.otherOrganizationId,
      type: "OWNER",
      unitId: otherUnit!,
      userId: otherOwner!,
    });

    assert.equal(
      await repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: FROZEN_AT,
      }),
      "created",
    );
    const roster = await readRoster(fixture);
    assert.equal(roster.passingThreshold, "0.5000");
    assert.equal(roster.quorumThreshold, "0.5000");
    assert.deepEqual(roster.units, [
      {
        unitId: unitA,
        weight: "1.0000",
        userIds: [ownerA, coOwnerA].sort(),
      },
      { unitId: unitB, weight: "1.0000", userIds: [ownerB] },
    ].sort((left, right) => left.unitId!.localeCompare(right.unitId!)));
  } finally {
    await deleteFixture(fixture);
  }
});

test("tenant voting prefers tenants and otherwise falls back to owners", async () => {
  const fixture = await createFixture("TENANT_VOTING");
  const repository = createMotionsRepository(fixture.database.prisma);
  const [tenanted, fallback, endedTenant] = fixture.unitIds;
  const [ownerA, tenantA, tenantB, ownerB, coOwnerB, ownerC, oldTenant, futureTenant] =
    fixture.userIds;

  try {
    await addMembership(fixture, { type: "OWNER", unitId: tenanted!, userId: ownerA! });
    await addMembership(fixture, { type: "TENANT", unitId: tenanted!, userId: tenantA! });
    await addMembership(fixture, { type: "TENANT", unitId: tenanted!, userId: tenantB! });
    await addMembership(fixture, { type: "OWNER", unitId: fallback!, userId: ownerB! });
    await addMembership(fixture, { type: "OWNER", unitId: fallback!, userId: coOwnerB! });
    await addMembership(fixture, {
      type: "TENANT",
      unitId: fallback!,
      userId: futureTenant!,
      validFrom: new Date(FROZEN_AT.getTime() + 1),
    });
    await addMembership(fixture, { type: "OWNER", unitId: endedTenant!, userId: ownerC! });
    await addMembership(fixture, {
      type: "TENANT",
      unitId: endedTenant!,
      userId: oldTenant!,
      validTo: FROZEN_AT,
    });

    await repository.freezeRosterAndEnqueueOpen({
      motionId: fixture.motionId,
      frozenAt: FROZEN_AT,
    });
    const roster = await readRoster(fixture);
    assert.deepEqual(roster.units, [
      { unitId: tenanted, weight: "1.0000", userIds: [tenantA, tenantB].sort() },
      { unitId: fallback, weight: "1.0000", userIds: [ownerB, coOwnerB].sort() },
      { unitId: endedTenant, weight: "1.0000", userIds: [ownerC] },
    ].sort((left, right) => left.unitId!.localeCompare(right.unitId!)));
  } finally {
    await deleteFixture(fixture);
  }
});

test("open replay preserves the frozen roster after live membership changes", async () => {
  const fixture = await createFixture("TENANT_VOTING");
  const repository = createMotionsRepository(fixture.database.prisma);
  const [unitId] = fixture.unitIds;
  const [ownerId, tenantId] = fixture.userIds;

  try {
    await addMembership(fixture, { type: "OWNER", unitId: unitId!, userId: ownerId! });
    assert.equal(
      await repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: FROZEN_AT,
      }),
      "created",
    );
    await addMembership(fixture, { type: "TENANT", unitId: unitId!, userId: tenantId! });
    assert.equal(
      await repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: new Date(FROZEN_AT.getTime() + 60_000),
      }),
      "existing",
    );
    assert.deepEqual((await readRoster(fixture)).units, [
      { unitId, weight: "1.0000", userIds: [ownerId] },
    ]);
  } finally {
    await deleteFixture(fixture);
  }
});

test("invalid or empty published motions leave no partial open state", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);

  try {
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: FROZEN_AT,
      }),
      InvalidFrozenRosterError,
    );
    await addMembership(fixture, {
      type: "OWNER",
      unitId: fixture.unitIds[0]!,
      userId: fixture.userIds[0]!,
    });
    await fixture.database.prisma.motion.update({
      where: { id: fixture.motionId },
      data: { passingThreshold: "0.50001" },
    });
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: FROZEN_AT,
      }),
      InvalidFrozenRosterError,
    );
    assert.equal(
      await fixture.database.prisma.motionRosterSnapshot.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
    assert.equal(
      await fixture.database.prisma.motionCommand.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
  } finally {
    await deleteFixture(fixture);
  }
});

test("non-published motions cannot freeze a roster or enqueue open", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);

  try {
    await addMembership(fixture, {
      type: "OWNER",
      unitId: fixture.unitIds[0]!,
      userId: fixture.userIds[0]!,
    });
    await fixture.database.prisma.motion.update({
      where: { id: fixture.motionId },
      data: { status: "DRAFT" },
    });

    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: FROZEN_AT,
      }),
      InvalidFrozenRosterError,
    );
    assert.equal(
      await fixture.database.prisma.motionRosterSnapshot.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
    assert.equal(
      await fixture.database.prisma.motionCommand.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
  } finally {
    await deleteFixture(fixture);
  }
});

test("the database rejects incomplete snapshots and open commands atomically", async () => {
  const fixture = await createFixture();
  const cases = [
    { name: "command without snapshot", snapshot: false, unit: false, command: true },
    { name: "snapshot without units", snapshot: true, unit: false, command: true },
    { name: "unit without authorization", snapshot: true, unit: true, command: true },
    { name: "snapshot without command", snapshot: true, unit: false, command: false },
  ];

  try {
    for (const scenario of cases) {
      await assert.rejects(
        fixture.database.prisma.$transaction(async (transaction) => {
          if (scenario.snapshot) {
            await transaction.motionRosterSnapshot.create({
              data: {
                motionId: fixture.motionId,
                organizationId: fixture.organizationId,
                passingThreshold: "0.5000",
                quorumBasis: "HEADCOUNT",
                quorumThreshold: "0.5000",
                frozenAt: FROZEN_AT,
              },
            });
          }
          if (scenario.unit) {
            await transaction.motionRosterUnit.create({
              data: {
                id: randomUUID(),
                motionId: fixture.motionId,
                unitId: fixture.unitIds[0]!,
                weight: "1.0000",
              },
            });
          }
          if (scenario.command) {
            await transaction.motionCommand.create({
              data: {
                id: randomUUID(),
                motionId: fixture.motionId,
                type: "OPEN",
                createdAt: FROZEN_AT,
              },
            });
          }
        }),
        (error) => getPostgresErrorCode(error) === "23514",
        scenario.name,
      );
      assert.equal(
        await fixture.database.prisma.motionRosterSnapshot.count({
          where: { motionId: fixture.motionId },
        }),
        0,
        scenario.name,
      );
      assert.equal(
        await fixture.database.prisma.motionRosterUnit.count({
          where: { motionId: fixture.motionId },
        }),
        0,
        scenario.name,
      );
      assert.equal(
        await fixture.database.prisma.motionCommand.count({
          where: { motionId: fixture.motionId },
        }),
        0,
        scenario.name,
      );
    }
  } finally {
    await deleteFixture(fixture);
  }
});

test("the database rejects a roster unit from another organization", async () => {
  const fixture = await createFixture();

  try {
    await assert.rejects(
      fixture.database.prisma.$transaction(async (transaction) => {
        await transaction.motionRosterSnapshot.create({
          data: {
            motionId: fixture.motionId,
            organizationId: fixture.organizationId,
            passingThreshold: "0.5000",
            quorumBasis: "HEADCOUNT",
            quorumThreshold: "0.5000",
            frozenAt: FROZEN_AT,
            units: {
              create: {
                id: randomUUID(),
                unitId: fixture.unitIds.at(-1)!,
                weight: "1.0000",
                authorizations: {
                  create: { id: randomUUID(), userId: fixture.userIds[0]! },
                },
              },
            },
          },
        });
        await transaction.motionCommand.create({
          data: {
            id: randomUUID(),
            motionId: fixture.motionId,
            type: "OPEN",
            createdAt: FROZEN_AT,
          },
        });
      }),
      (error) => getPostgresErrorCode(error) === "23514",
    );
    assert.equal(
      await fixture.database.prisma.motionRosterSnapshot.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
    assert.equal(
      await fixture.database.prisma.motionCommand.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
  } finally {
    await deleteFixture(fixture);
  }
});

test("concurrent exact opens create one snapshot and command", async () => {
  const fixture = await createFixture();
  const secondDatabase = createDatabaseClient(testDatabaseUrl);
  const first = createMotionsRepository(fixture.database.prisma);
  const second = createMotionsRepository(secondDatabase.prisma);

  try {
    await addMembership(fixture, {
      type: "OWNER",
      unitId: fixture.unitIds[0]!,
      userId: fixture.userIds[0]!,
    });
    assert.deepEqual(
      (await Promise.all([
        first.freezeRosterAndEnqueueOpen({ motionId: fixture.motionId, frozenAt: FROZEN_AT }),
        second.freezeRosterAndEnqueueOpen({ motionId: fixture.motionId, frozenAt: FROZEN_AT }),
      ])).sort(),
      ["created", "existing"],
    );
    assert.equal(
      await fixture.database.prisma.motionCommand.count({
        where: { motionId: fixture.motionId, type: "OPEN" },
      }),
      1,
    );
  } finally {
    await secondDatabase.disconnect();
    await deleteFixture(fixture);
  }
});

test("organization coordination timeout rolls back the complete open", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma, {
    lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 100 },
  });
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  const blocker = await pool.connect();

  try {
    await addMembership(fixture, {
      type: "OWNER",
      unitId: fixture.unitIds[0]!,
      userId: fixture.userIds[0]!,
    });
    await blocker.query("BEGIN");
    await blocker.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
      [`${ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX}${fixture.organizationId}`],
    );
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        motionId: fixture.motionId,
        frozenAt: FROZEN_AT,
      }),
      UserLifecycleTimeoutError,
    );
    assert.equal(
      await fixture.database.prisma.motionRosterSnapshot.count({
        where: { motionId: fixture.motionId },
      }),
      0,
    );
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    await pool.end();
    await deleteFixture(fixture);
  }
});

test("erasure that holds the user lock first is excluded before freeze", async () => {
  const fixture = await createFixture("TENANT_VOTING");
  const repository = createMotionsRepository(fixture.database.prisma);
  const [unitId] = fixture.unitIds;
  const [ownerId, tenantId] = fixture.userIds;
  const tenantMembershipId = randomUUID();
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  const erasure = await pool.connect();

  try {
    await addMembership(fixture, { type: "OWNER", unitId: unitId!, userId: ownerId! });
    await fixture.database.prisma.membership.create({
      data: {
        id: tenantMembershipId,
        organizationId: fixture.organizationId,
        unitId,
        userId: tenantId,
        type: "TENANT",
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
      },
    });
    await erasure.query("BEGIN");
    const pid = await erasure.query<{ pid: number }>(
      "SELECT pg_backend_pid()::integer AS pid",
    );
    await erasure.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [tenantId]);
    await erasure.query(
      `UPDATE users
       SET email = NULL,
           first_name = NULL,
           last_name = NULL,
           password_hash = NULL,
           oauth_provider = NULL,
           oauth_subject = NULL,
           totp_secret = NULL,
           anonymized_at = $2,
           updated_at = $2
       WHERE id = $1`,
      [tenantId, FROZEN_AT],
    );
    await erasure.query(
      `UPDATE memberships SET valid_to = $2, updated_at = $2 WHERE user_id = $1`,
      [tenantId, FROZEN_AT],
    );

    const opening = repository.freezeRosterAndEnqueueOpen({
      motionId: fixture.motionId,
      frozenAt: FROZEN_AT,
    });
    await waitForBlockedBackend(fixture.database, pid.rows[0]!.pid);
    await erasure.query("COMMIT");
    assert.equal(await opening, "created");
    assert.deepEqual((await readRoster(fixture)).units, [
      { unitId, weight: "1.0000", userIds: [ownerId] },
    ]);
  } finally {
    await erasure.query("ROLLBACK").catch(() => undefined);
    erasure.release();
    await pool.end();
    await deleteFixture(fixture);
  }
});

test("freeze that holds the user lock first survives later erasure", async () => {
  const fixture = await createFixture("TENANT_VOTING");
  const repository = createMotionsRepository(fixture.database.prisma);
  const erasureDatabase = createDatabaseClient(testDatabaseUrl);
  const [unitId] = fixture.unitIds;
  const [ownerId, tenantId] = fixture.userIds;
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  const pause = await pool.connect();
  let triggerInstalled = false;

  try {
    await addMembership(fixture, { type: "OWNER", unitId: unitId!, userId: ownerId! });
    await addMembership(fixture, { type: "TENANT", unitId: unitId!, userId: tenantId! });
    await installSnapshotPauseTrigger(fixture.database);
    triggerInstalled = true;
    await pause.query("BEGIN");
    const pid = await pause.query<{ pid: number }>(
      `SELECT pg_backend_pid()::integer AS pid,
              pg_advisory_xact_lock($1)`,
      [MOTION_SNAPSHOT_PAUSE_LOCK],
    );

    const opening = repository.freezeRosterAndEnqueueOpen({
      motionId: fixture.motionId,
      frozenAt: FROZEN_AT,
    });
    const openingPid = await waitForBlockedBackend(
      fixture.database,
      pid.rows[0]!.pid,
    );
    const erasing = erasureDatabase.prisma.$transaction(async (transaction) => {
      await transaction.user.update({
        where: { id: tenantId },
        data: {
          email: null,
          firstName: null,
          lastName: null,
          passwordHash: null,
          oauthProvider: null,
          oauthSubject: null,
          totpSecret: null,
          anonymizedAt: FROZEN_AT,
          updatedAt: FROZEN_AT,
        },
      });
      await transaction.membership.updateMany({
        where: { userId: tenantId, validTo: null },
        data: { validTo: FROZEN_AT, updatedAt: FROZEN_AT },
      });
    });
    await waitForBlockedBackend(fixture.database, openingPid);
    await pause.query("COMMIT");
    assert.equal(await opening, "created");
    await erasing;
    assert.deepEqual((await readRoster(fixture)).units, [
      { unitId, weight: "1.0000", userIds: [tenantId] },
    ]);
  } finally {
    await pause.query("ROLLBACK").catch(() => undefined);
    pause.release();
    await pool.end();
    await erasureDatabase.disconnect();
    if (triggerInstalled) await removeSnapshotPauseTrigger(fixture.database);
    await deleteFixture(fixture);
  }
});

test("the committed snapshot and command remain immutable", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);

  try {
    await addMembership(fixture, {
      type: "OWNER",
      unitId: fixture.unitIds[0]!,
      userId: fixture.userIds[0]!,
    });
    await repository.freezeRosterAndEnqueueOpen({
      motionId: fixture.motionId,
      frozenAt: FROZEN_AT,
    });
    const unit = await fixture.database.prisma.motionRosterUnit.findFirstOrThrow({
      where: { motionId: fixture.motionId },
    });
    const command = await fixture.database.prisma.motionCommand.findFirstOrThrow({
      where: { motionId: fixture.motionId },
    });
    await assert.rejects(
      fixture.database.prisma.motionRosterUnit.update({
        where: { id: unit.id },
        data: { weight: "2.0000" },
      }),
      (error) => getPostgresErrorCode(error) === "55000",
    );
    await assert.rejects(
      fixture.database.prisma.motionCommand.delete({ where: { id: command.id } }),
      (error) => getPostgresErrorCode(error) === "55000",
    );
    await assert.rejects(
      fixture.database.prisma.motionRosterUnit.create({
        data: {
          id: randomUUID(),
          motionId: fixture.motionId,
          unitId: fixture.unitIds[1]!,
          weight: "1.0000",
        },
      }),
      (error) => getPostgresErrorCode(error) === "55000",
    );
    await assert.rejects(
      fixture.database.prisma.motionRosterAuthorization.create({
        data: {
          id: randomUUID(),
          rosterUnitId: unit.id,
          userId: fixture.userIds[1]!,
        },
      }),
      (error) => getPostgresErrorCode(error) === "55000",
    );
    assert.equal(
      await fixture.database.prisma.motionRosterUnit.count({
        where: { motionId: fixture.motionId },
      }),
      1,
    );
    assert.equal(
      await fixture.database.prisma.motionRosterAuthorization.count({
        where: { rosterUnitId: unit.id },
      }),
      1,
    );
  } finally {
    await deleteFixture(fixture);
  }
});
