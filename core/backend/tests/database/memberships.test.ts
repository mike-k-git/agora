import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Pool } from "pg";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { UserLifecycleTimeoutError } from "../../src/modules/auth/user-lifecycle";
import { ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX } from "../../src/modules/memberships/coordination";
import {
  ActiveMembershipExistsError,
  createMembershipsRepository,
} from "../../src/modules/memberships/repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const FIXED_NOW = new Date("2026-06-01T12:00:00.000Z");

async function seedOrganizationUnitUser(database: DatabaseClient) {
  const organizationId = randomUUID();
  const unitId = randomUUID();
  const userId = randomUUID();

  await database.prisma.organization.create({
    data: { id: organizationId, name: "Atlas Tower" },
  });
  await database.prisma.unit.create({
    data: {
      id: unitId,
      organizationId,
      number: `3B-${randomUUID().slice(0, 8)}`,
    },
  });
  await database.prisma.user.create({ data: { id: userId } });

  return { organizationId, unitId, userId };
}

function makeCreateInput(overrides: {
  userId: string;
  organizationId: string;
  unitId: string;
}) {
  return {
    actorUserId: overrides.userId,
    id: randomUUID(),
    userId: overrides.userId,
    organizationId: overrides.organizationId,
    unitId: overrides.unitId,
    type: "OWNER" as const,
    validFrom: FIXED_NOW,
    validTo: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
  };
}

async function cleanupMembershipRows(
  database: DatabaseClient,
  membershipIds: string[],
  organizationId: string,
  unitId: string,
  userIds: string[],
): Promise<void> {
  await database.prisma.membership.deleteMany({
    where: { id: { in: membershipIds } },
  });
  await database.prisma.unit.deleteMany({ where: { id: unitId } });
  await database.prisma.organization.deleteMany({
    where: { id: organizationId },
  });
  await database.prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

test("assignment creates the membership and blocks active duplicates", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createMembershipsRepository(database.prisma);
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const membershipIds: string[] = [];

  try {
    const created = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(created.id);

    assert.equal(created.unitId, unitId);
    assert.equal(created.type, "OWNER");
    assert.equal(created.validTo, null);

    await assert.rejects(
      repository.createMembership(
        makeCreateInput({ userId, organizationId, unitId }),
      ),
      (error: unknown) => error instanceof ActiveMembershipExistsError,
    );

    const stored = await database.prisma.membership.findUnique({
      where: { id: created.id },
    });
    assert.equal(stored?.userId, userId);
    assert.equal(stored?.organizationId, organizationId);
  } finally {
    await cleanupMembershipRows(
      database,
      membershipIds,
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});

test("assignment waits for the organization roster boundary before user locks", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createMembershipsRepository(database.prisma, {
    lockTimeoutMs: 50,
    statementTimeoutMs: 100,
  });
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const blocker = await pool.connect();

  try {
    await blocker.query("BEGIN");
    await blocker.query(
      `SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0::bigint))`,
      [`${ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX}${organizationId}`],
    );
    await assert.rejects(
      repository.createMembership(
        makeCreateInput({ userId, organizationId, unitId }),
      ),
      UserLifecycleTimeoutError,
    );
    assert.equal(
      await database.prisma.membership.count({ where: { organizationId } }),
      0,
    );
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    await pool.end();
    await cleanupMembershipRows(
      database,
      [],
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});

test("membership updates wait for the organization roster boundary", async () => {
  const database = createDatabaseClient(databaseUrl);
  const setupRepository = createMembershipsRepository(database.prisma);
  const repository = createMembershipsRepository(database.prisma, {
    lockTimeoutMs: 50,
    statementTimeoutMs: 100,
  });
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const membership = await setupRepository.createMembership(
    makeCreateInput({ userId, organizationId, unitId }),
  );
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const blocker = await pool.connect();

  try {
    await blocker.query("BEGIN");
    await blocker.query(
      `SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 0::bigint))`,
      [`${ORGANIZATION_MEMBERSHIP_LOCK_NAME_PREFIX}${organizationId}`],
    );
    await assert.rejects(
      repository.updateMembership(userId, membership.id, {
        type: "TENANT",
        updatedAt: FIXED_NOW,
      }),
      UserLifecycleTimeoutError,
    );
    assert.equal(
      (await database.prisma.membership.findUniqueOrThrow({
        where: { id: membership.id },
      })).type,
      "OWNER",
    );
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
    await pool.end();
    await cleanupMembershipRows(
      database,
      [membership.id],
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});

test("an ended membership frees the unit for a new assignment", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createMembershipsRepository(database.prisma);
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const membershipIds: string[] = [];

  try {
    const first = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(first.id);

    const ended = await repository.updateMembership(userId, first.id, {
      validTo: FIXED_NOW,
      updatedAt: FIXED_NOW,
    });
    assert.equal(ended.kind, "updated");
    if (ended.kind === "updated") {
      assert.equal(ended.membership.validTo?.getTime(), FIXED_NOW.getTime());
    }

    const second = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(second.id);
    assert.equal(second.type, "OWNER");
  } finally {
    await cleanupMembershipRows(
      database,
      membershipIds,
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});

test("a future-ended membership still blocks a duplicate assignment", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createMembershipsRepository(database.prisma);
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const membershipIds: string[] = [];
  const future = new Date("2026-06-02T12:00:00.000Z");

  try {
    const first = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(first.id);

    const ended = await repository.updateMembership(userId, first.id, {
      validTo: future,
      updatedAt: FIXED_NOW,
    });
    assert.equal(ended.kind, "updated");

    await assert.rejects(
      repository.createMembership(
        makeCreateInput({ userId, organizationId, unitId }),
      ),
      (error: unknown) => error instanceof ActiveMembershipExistsError,
    );
  } finally {
    await cleanupMembershipRows(
      database,
      membershipIds,
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});

test("reactivating an ended membership conflicts with an active one", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createMembershipsRepository(database.prisma);
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const membershipIds: string[] = [];

  try {
    const first = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(first.id);
    await repository.updateMembership(userId, first.id, {
      validTo: FIXED_NOW,
      updatedAt: FIXED_NOW,
    });

    const second = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(second.id);

    await assert.rejects(
      repository.updateMembership(userId, first.id, {
        validTo: null,
        updatedAt: FIXED_NOW,
      }),
      (error: unknown) => error instanceof ActiveMembershipExistsError,
    );
  } finally {
    await cleanupMembershipRows(
      database,
      membershipIds,
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});

test("role changes and missing memberships are reported", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createMembershipsRepository(database.prisma);
  const { organizationId, unitId, userId } =
    await seedOrganizationUnitUser(database);
  const membershipIds: string[] = [];

  try {
    const created = await repository.createMembership(
      makeCreateInput({ userId, organizationId, unitId }),
    );
    membershipIds.push(created.id);

    const changed = await repository.updateMembership(userId, created.id, {
      type: "TENANT",
      updatedAt: FIXED_NOW,
    });
    assert.equal(changed.kind, "updated");
    if (changed.kind === "updated") {
      assert.equal(changed.membership.type, "TENANT");
    }

    const missing = await repository.updateMembership(userId, randomUUID(), {
      type: "TENANT",
      updatedAt: FIXED_NOW,
    });
    assert.deepEqual(missing, { kind: "not-found" });

    assert.equal(await repository.userExists(userId), true);
    assert.equal(await repository.userExists(randomUUID()), false);
  } finally {
    await cleanupMembershipRows(
      database,
      membershipIds,
      organizationId,
      unitId,
      [userId],
    );
    await database.disconnect();
  }
});
