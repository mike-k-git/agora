import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Pool } from "pg";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { getPostgresErrorCode } from "../../src/database/errors";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import {
  createMotionsRepository,
  InactiveRosterUserError,
  InvalidFrozenRosterError,
  MotionOpenConflictError,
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

interface MotionFixture {
  database: DatabaseClient;
  motionId: string;
  organizationId: string;
  unitIds: [string, string];
  userIds: [string, string, string];
}

async function createFixture(): Promise<MotionFixture> {
  const database = createDatabaseClient(testDatabaseUrl);
  const organizationId = randomUUID();
  const motionId = randomUUID();
  const unitIds: [string, string] = [randomUUID(), randomUUID()];
  const userIds: [string, string, string] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];

  await database.prisma.organization.create({
    data: {
      id: organizationId,
      name: "Frozen roster fixture",
      units: {
        create: unitIds.map((id, index) => ({ id, number: `R${index + 1}` })),
      },
      motions: {
        create: {
          id: motionId,
          title: "Persistence contract",
          status: "PUBLISHED",
          voteType: "OWNER_VOTING",
          passingThreshold: "0.5000",
          quorumThreshold: "0.5000",
        },
      },
    },
  });
  await database.prisma.user.createMany({
    data: userIds.map((id, index) => ({
      id,
      email: `roster-${index}-${id}@example.com`,
    })),
  });

  return { database, motionId, organizationId, unitIds, userIds };
}

async function deleteFixture(fixture: MotionFixture): Promise<void> {
  const { database, motionId, organizationId, userIds } = fixture;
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
  await database.prisma.motion.deleteMany({ where: { id: motionId } });
  await database.prisma.unit.deleteMany({ where: { organizationId } });
  await database.prisma.organization.deleteMany({ where: { id: organizationId } });
  await database.prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await database.disconnect();
}

function openInput(fixture: MotionFixture) {
  return {
    motionId: fixture.motionId,
    organizationId: fixture.organizationId,
    passingThreshold: "0.5",
    quorumThreshold: "0.5000",
    frozenAt: new Date("2026-09-28T10:00:00.000Z"),
    units: [
      {
        unitId: fixture.unitIds[0],
        weight: "1",
        userIds: [fixture.userIds[1], fixture.userIds[0]],
      },
      {
        unitId: fixture.unitIds[1],
        weight: "1.0000",
        userIds: [fixture.userIds[2]],
      },
    ],
  };
}

test("freezing a roster atomically persists an immutable open command", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);

  try {
    assert.equal(await repository.freezeRosterAndEnqueueOpen(openInput(fixture)), "created");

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
    assert.equal(snapshot.passingThreshold.toFixed(4), "0.5000");
    assert.equal(snapshot.quorumBasis, "HEADCOUNT");
    assert.equal(snapshot.quorumThreshold.toFixed(4), "0.5000");
    assert.deepEqual(
      snapshot.units.map((unit) => ({
        unitId: unit.unitId,
        weight: unit.weight.toFixed(4),
        userIds: unit.authorizations.map(({ userId }) => userId),
      })),
      openInput(fixture).units
        .map((unit) => ({
          unitId: unit.unitId,
          weight: "1.0000",
          userIds: [...unit.userIds].sort(),
        }))
        .sort((left, right) => left.unitId.localeCompare(right.unitId)),
    );

    const command = await fixture.database.prisma.motionCommand.findFirstOrThrow({
      where: { motionId: fixture.motionId, type: "OPEN" },
    });
    assert.equal(command.status, "PENDING");
    assert.equal(command.attemptCount, 0);
    assert.equal(command.nextAttemptAt.toISOString(), "2026-09-28T10:00:00.000Z");

    await assert.rejects(
      fixture.database.prisma.motionRosterUnit.update({
        where: { id: snapshot.units[0]!.id },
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
          unitId: fixture.unitIds[0],
          weight: "1.0000",
        },
      }),
      (error) => getPostgresErrorCode(error) === "55000",
    );
    await assert.rejects(
      fixture.database.prisma.motionRosterAuthorization.create({
        data: {
          id: randomUUID(),
          rosterUnitId: snapshot.units[0]!.id,
          userId: fixture.userIds[0],
        },
      }),
      (error) => getPostgresErrorCode(error) === "55000",
    );
  } finally {
    await deleteFixture(fixture);
  }
});

test("freezing requires the published motion's persisted policy", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);
  const input = openInput(fixture);

  try {
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        ...input,
        passingThreshold: "0.6000",
      }),
      InvalidFrozenRosterError,
    );
    await fixture.database.prisma.motion.update({
      where: { id: fixture.motionId },
      data: { status: "DRAFT" },
    });
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen(input),
      InvalidFrozenRosterError,
    );
    await fixture.database.prisma.motion.update({
      where: { id: fixture.motionId },
      data: { status: "PUBLISHED", passingThreshold: "0.50001" },
    });
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen(input),
      InvalidFrozenRosterError,
    );
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        ...input,
        units: [{ ...input.units[0]!, weight: "1.00001" }, input.units[1]!],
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

test("concurrent exact opens create one snapshot and one command", async () => {
  const fixture = await createFixture();
  const first = createMotionsRepository(fixture.database.prisma);
  const secondDatabase = createDatabaseClient(testDatabaseUrl);
  const second = createMotionsRepository(secondDatabase.prisma);

  try {
    assert.deepEqual(
      (await Promise.all([
        first.freezeRosterAndEnqueueOpen(openInput(fixture)),
        second.freezeRosterAndEnqueueOpen(openInput(fixture)),
      ])).sort(),
      ["created", "existing"],
    );
    assert.equal(
      await fixture.database.prisma.motionRosterSnapshot.count({
        where: { motionId: fixture.motionId },
      }),
      1,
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

test("an exact open replay is idempotent and a different payload conflicts", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);
  const input = openInput(fixture);

  try {
    assert.equal(await repository.freezeRosterAndEnqueueOpen(input), "created");
    assert.equal(
      await repository.freezeRosterAndEnqueueOpen({
        ...input,
        frozenAt: new Date("2026-09-28T11:00:00.000Z"),
        units: [...input.units].reverse(),
      }),
      "existing",
    );
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen({
        ...input,
        units: [{ ...input.units[0]!, weight: "2.0000" }, input.units[1]!],
      }),
      MotionOpenConflictError,
    );
    assert.equal(
      await fixture.database.prisma.motionCommand.count({
        where: { motionId: fixture.motionId, type: "OPEN" },
      }),
      1,
    );
  } finally {
    await deleteFixture(fixture);
  }
});

test("inactive roster users roll back the snapshot and command", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma);

  try {
    await fixture.database.prisma.user.update({
      where: { id: fixture.userIds[0] },
      data: {
        email: null,
        firstName: null,
        lastName: null,
        passwordHash: null,
        oauthProvider: null,
        oauthSubject: null,
        totpSecret: null,
        anonymizedAt: new Date("2026-09-28T09:00:00.000Z"),
      },
    });

    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen(openInput(fixture)),
      InactiveRosterUserError,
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

test("a lifecycle lock timeout leaves no partial frozen roster", async () => {
  const fixture = await createFixture();
  const repository = createMotionsRepository(fixture.database.prisma, {
    lifecycleTimeouts: { lockTimeoutMs: 50, statementTimeoutMs: 100 },
  });
  const pool = new Pool({ connectionString: testDatabaseUrl, max: 1 });
  const blocker = await pool.connect();

  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [
      fixture.userIds[0],
    ]);
    await assert.rejects(
      repository.freezeRosterAndEnqueueOpen(openInput(fixture)),
      UserLifecycleTimeoutError,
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
    await blocker.query("ROLLBACK");
    blocker.release();
    await pool.end();
    await deleteFixture(fixture);
  }
});

test("the database rejects incomplete opens and cross-organization units", async () => {
  const fixture = await createFixture();
  const otherOrganizationId = randomUUID();
  const otherUnitId = randomUUID();

  try {
    await fixture.database.prisma.organization.create({
      data: {
        id: otherOrganizationId,
        units: { create: { id: otherUnitId, number: "OTHER" } },
      },
    });

    await assert.rejects(
      fixture.database.prisma.$transaction(async (transaction) => {
        await transaction.motionCommand.create({
          data: {
            id: randomUUID(),
            motionId: fixture.motionId,
            type: "OPEN",
            createdAt: new Date(),
          },
        });
      }),
      (error) => getPostgresErrorCode(error) === "23514",
    );

    await assert.rejects(
      fixture.database.prisma.$transaction(async (transaction) => {
        await transaction.motionRosterSnapshot.create({
          data: {
            motionId: fixture.motionId,
            organizationId: fixture.organizationId,
            passingThreshold: "0.5000",
            quorumBasis: "HEADCOUNT",
            quorumThreshold: "0.5000",
            frozenAt: new Date(),
            units: {
              create: {
                id: randomUUID(),
                unitId: otherUnitId,
                weight: "1.0000",
                authorizations: {
                  create: { id: randomUUID(), userId: fixture.userIds[0] },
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
            createdAt: new Date(),
          },
        });
      }),
      (error) => getPostgresErrorCode(error) === "23514",
    );
  } finally {
    await fixture.database.prisma.unit.deleteMany({ where: { id: otherUnitId } });
    await fixture.database.prisma.organization.deleteMany({
      where: { id: otherOrganizationId },
    });
    await deleteFixture(fixture);
  }
});
