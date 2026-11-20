import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import { createOrganizationsRepository } from "../../src/modules/organizations/repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const NOW = new Date("2026-06-01T12:00:00.000Z");

interface Shell {
  organizationId: string;
  unitId: string;
  inviteId: string;
  draftMotionId: string;
}

async function seedUser(database: DatabaseClient): Promise<string> {
  const id = randomUUID();
  await database.prisma.user.create({ data: { id } });
  return id;
}

// An organization with an admin, a unit, a pending invite and a draft motion:
// everything the delete is allowed to take along.
async function seedShell(
  database: DatabaseClient,
  adminUserId: string,
): Promise<Shell> {
  const organizationId = randomUUID();
  const unitId = randomUUID();
  const inviteId = randomUUID();
  const draftMotionId = randomUUID();

  await database.prisma.organization.create({
    data: { id: organizationId, name: "Atlas Tower" },
  });
  await database.prisma.organizationAdmin.create({
    data: { id: randomUUID(), userId: adminUserId, organizationId },
  });
  await database.prisma.unit.create({
    data: { id: unitId, organizationId, number: "3B" },
  });
  await database.prisma.invite.create({
    data: {
      id: inviteId,
      email: `${inviteId}@example.com`,
      organizationId,
      unitId,
      role: "OWNER",
      tokenHash: randomUUID(),
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    },
  });
  await database.prisma.motion.create({
    data: {
      id: draftMotionId,
      organizationId,
      title: "Roof",
      status: "DRAFT",
      createdByUserId: adminUserId,
      createdAt: NOW,
      updatedAt: NOW,
    },
  });

  return { organizationId, unitId, inviteId, draftMotionId };
}

async function counts(database: DatabaseClient, shell: Shell) {
  const { organizationId, unitId, inviteId, draftMotionId } = shell;
  return {
    organization: await database.prisma.organization.count({
      where: { id: organizationId },
    }),
    admins: await database.prisma.organizationAdmin.count({
      where: { organizationId },
    }),
    unit: await database.prisma.unit.count({ where: { id: unitId } }),
    invite: await database.prisma.invite.count({ where: { id: inviteId } }),
    draft: await database.prisma.motion.count({ where: { id: draftMotionId } }),
  };
}

const ALL_PRESENT = { organization: 1, admins: 1, unit: 1, invite: 1, draft: 1 };
const ALL_GONE = { organization: 0, admins: 0, unit: 0, invite: 0, draft: 0 };

async function purge(
  database: DatabaseClient,
  shells: Shell[],
  userIds: string[],
): Promise<void> {
  for (const { organizationId } of shells) {
    // Status transitions are append-only, so a published motion stays behind.
    await database.prisma.membership.deleteMany({ where: { organizationId } });
    await database.prisma.invite.deleteMany({ where: { organizationId } });
    await database.prisma.organizationAdmin.deleteMany({
      where: { organizationId },
    });
    await database.prisma.motion.deleteMany({
      where: { organizationId, status: "DRAFT" },
    });
    await database.prisma.unit.deleteMany({ where: { organizationId } });
    await database.prisma.organization
      .deleteMany({ where: { id: organizationId } })
      .catch(() => undefined);
  }
  await database.prisma.user
    .deleteMany({ where: { id: { in: userIds } } })
    .catch(() => undefined);
}

test("2.10-A: deleting an empty shell removes it with its draft motion, invite, unit and admin, and only it", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationsRepository(database.prisma);
  const adminId = await seedUser(database);
  const target = await seedShell(database, adminId);
  const neighbour = await seedShell(database, adminId);

  try {
    assert.deepEqual(await counts(database, target), ALL_PRESENT);

    assert.equal(
      await repository.deleteOrganization(adminId, target.organizationId),
      "deleted",
    );

    assert.deepEqual(await counts(database, target), ALL_GONE);
    // Scoped: the other organization of the same admin is untouched.
    assert.deepEqual(await counts(database, neighbour), ALL_PRESENT);

    assert.equal(
      await repository.deleteOrganization(adminId, target.organizationId),
      "not-found",
    );
  } finally {
    await purge(database, [target, neighbour], [adminId]);
    await database.disconnect();
  }
});

test("2.12-A: a motion past draft blocks the deletion and nothing is removed", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationsRepository(database.prisma);
  const adminId = await seedUser(database);
  const shell = await seedShell(database, adminId);
  const publishedId = randomUUID();

  try {
    await database.prisma.motion.create({
      data: {
        id: publishedId,
        organizationId: shell.organizationId,
        title: "Lift",
        description: "Replace the lift",
        status: "DRAFT",
        voteType: "OWNER_VOTING",
        quorumThreshold: "0.5",
        passingThreshold: "0.5",
        opensAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
        closesAt: new Date(Date.now() + 4 * 60 * 60 * 1000),
        createdByUserId: adminId,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    // A draft leaves preparation only through publication, which writes an
    // append-only status transition: the motion can never be removed again.
    // The journal needs the acting user, set for this transaction only.
    await database.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT set_config('agora.motion_status_actor', ${adminId}, true)`;
      await transaction.motion.update({
        where: { id: publishedId },
        data: { status: "PUBLISHED" },
      });
    });

    assert.equal(
      await repository.deleteOrganization(adminId, shell.organizationId),
      "blocked",
    );

    // Atomic: the draft, the unit, the invite and the admin are all still there.
    assert.deepEqual(await counts(database, shell), ALL_PRESENT);
    assert.equal(
      await database.prisma.motion.count({ where: { id: publishedId } }),
      1,
    );
  } finally {
    await purge(database, [shell], [adminId]);
    await database.disconnect();
  }
});

test("2.11-A: any membership, even an ended one, blocks the deletion", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createOrganizationsRepository(database.prisma);
  const adminId = await seedUser(database);
  const tenantId = await seedUser(database);
  const shell = await seedShell(database, adminId);

  try {
    await database.prisma.membership.create({
      data: {
        id: randomUUID(),
        userId: tenantId,
        organizationId: shell.organizationId,
        unitId: shell.unitId,
        type: "TENANT",
        validFrom: new Date("2025-01-01T00:00:00.000Z"),
        validTo: new Date("2025-06-01T00:00:00.000Z"),
      },
    });

    assert.equal(
      await repository.deleteOrganization(adminId, shell.organizationId),
      "blocked",
    );
    assert.deepEqual(await counts(database, shell), ALL_PRESENT);
  } finally {
    await purge(database, [shell], [adminId, tenantId]);
    await database.disconnect();
  }
});
