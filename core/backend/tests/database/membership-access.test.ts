import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { createDatabaseClient, type DatabaseClient } from "../../src/database/prisma";
import { ApplicationError } from "../../src/errors/application-error";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createOrganizationsRepository } from "../../src/modules/organizations/repository";
import { createOrganizationsService } from "../../src/modules/organizations/service";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}
const testDatabaseUrl = databaseUrl;
const databaseName = decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1));
if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

const NOW = new Date("2026-10-01T12:00:00.000Z");
const before = new Date(NOW.getTime() - 1);
const after = new Date(NOW.getTime() + 1);

interface AccessFixture {
  database: DatabaseClient;
  userId: string;
  organizationId: string;
  unitId: string;
  membershipId: string;
}

async function withFixture(callback: (fixture: AccessFixture) => Promise<void>): Promise<void> {
  const database = createDatabaseClient(testDatabaseUrl);
  const fixture = {
    database,
    userId: randomUUID(),
    organizationId: randomUUID(),
    unitId: randomUUID(),
    membershipId: randomUUID(),
  };
  try {
    await database.prisma.user.create({
      data: { id: fixture.userId, email: `access-${fixture.userId}@example.com` },
    });
    await database.prisma.organization.create({
      data: { id: fixture.organizationId, name: "Temporal membership access" },
    });
    await database.prisma.unit.create({
      data: { id: fixture.unitId, organizationId: fixture.organizationId, number: "1A" },
    });
    await database.prisma.membership.create({
      data: {
        id: fixture.membershipId,
        userId: fixture.userId,
        organizationId: fixture.organizationId,
        unitId: fixture.unitId,
        type: "OWNER",
        validFrom: null,
        validTo: null,
      },
    });
    await callback(fixture);
  } finally {
    await database.prisma.membership.deleteMany({ where: { organizationId: fixture.organizationId } });
    await database.prisma.organizationAdmin.deleteMany({ where: { organizationId: fixture.organizationId } });
    await database.prisma.unit.deleteMany({ where: { organizationId: fixture.organizationId } });
    await database.prisma.organization.deleteMany({ where: { id: fixture.organizationId } });
    await database.prisma.user.deleteMany({ where: { id: fixture.userId } });
    await database.disconnect();
  }
}

test("membership start/end boundaries consistently gate auth and organization access", async () => {
  await withFixture(async ({ database, userId, organizationId, membershipId }) => {
    const auth = createAuthRepository(database.prisma);
    const repository = createOrganizationsRepository(database.prisma, () => NOW);
    const organizations = createOrganizationsService({ repository });
    const scenarios = [
      { name: "future start with no end", validFrom: after, validTo: null, active: false },
      { name: "future start with future end", validFrom: after, validTo: new Date(after.getTime() + 1), active: false },
      { name: "exact start", validFrom: NOW, validTo: after, active: true },
      { name: "no temporal bounds", validFrom: null, validTo: null, active: true },
      { name: "null start and future end", validFrom: null, validTo: after, active: true },
      { name: "past start with no end", validFrom: before, validTo: null, active: true },
      { name: "exact end", validFrom: before, validTo: NOW, active: false },
      { name: "null start and exact end", validFrom: null, validTo: NOW, active: false },
      { name: "expired", validFrom: null, validTo: before, active: false },
    ];
    for (const scenario of scenarios) {
      await database.prisma.membership.update({
        where: { id: membershipId },
        data: { validFrom: scenario.validFrom, validTo: scenario.validTo },
      });
      const access = await auth.findUserOrganizationAccess(userId, NOW);
      assert.deepEqual(
        access.memberships.map((membership) => membership.membershipId),
        scenario.active ? [membershipId] : [],
        scenario.name,
      );
      const visible = await repository.listVisibleOrganizations(userId);
      assert.deepEqual(visible.map((organization) => organization.id), scenario.active ? [organizationId] : [], scenario.name);
      const found = await repository.findVisibleOrganization(userId, organizationId);
      assert.equal(found?.id ?? null, scenario.active ? organizationId : null, scenario.name);
      if (scenario.active) {
        const detail = await organizations.getVisibleOrganization(userId, organizationId);
        assert.equal(detail.units.length, 1, scenario.name);
      } else {
        await assert.rejects(
          organizations.getVisibleOrganization(userId, organizationId),
          (error: unknown) => error instanceof ApplicationError && error.statusCode === 404,
          scenario.name,
        );
      }
    }
  });
});

test("an administrator retains organization access without a current membership", async () => {
  await withFixture(async ({ database, userId, organizationId, membershipId }) => {
    await database.prisma.membership.update({
      where: { id: membershipId },
      data: { validFrom: after },
    });
    await database.prisma.organizationAdmin.create({
      data: { id: randomUUID(), userId, organizationId },
    });
    const access = await createAuthRepository(database.prisma).findUserOrganizationAccess(userId, NOW);
    assert.deepEqual(access.memberships, []);
    assert.deepEqual(access.admins.map((admin) => admin.organizationId), [organizationId]);
    const repository = createOrganizationsRepository(database.prisma, () => NOW);
    assert.deepEqual((await repository.listVisibleOrganizations(userId)).map((organization) => organization.id), [organizationId]);
    assert.equal((await repository.findVisibleOrganization(userId, organizationId))?.id, organizationId);
    assert.equal((await repository.findOrganizationForAdmin(userId, organizationId))?.id, organizationId);
  });
});

test("future membership does not extend access after another membership ends", async () => {
  await withFixture(async ({ database, userId, organizationId, membershipId }) => {
    const futureUnitId = randomUUID();
    await database.prisma.unit.create({
      data: { id: futureUnitId, organizationId, number: "2A" },
    });
    await database.prisma.membership.create({
      data: {
        id: randomUUID(), userId, organizationId, unitId: futureUnitId,
        type: "TENANT", validFrom: after,
      },
    });
    const auth = createAuthRepository(database.prisma);
    const repository = createOrganizationsRepository(database.prisma, () => NOW);
    assert.deepEqual(
      (await auth.findUserOrganizationAccess(userId, NOW)).memberships.map((membership) => membership.membershipId),
      [membershipId],
    );
    assert.equal((await repository.listVisibleOrganizations(userId)).length, 1);
    await database.prisma.membership.update({
      where: { id: membershipId }, data: { validTo: NOW },
    });
    assert.deepEqual((await auth.findUserOrganizationAccess(userId, NOW)).memberships, []);
    assert.deepEqual(await repository.listVisibleOrganizations(userId), []);
    assert.equal(await repository.findVisibleOrganization(userId, organizationId), null);
  });
});
