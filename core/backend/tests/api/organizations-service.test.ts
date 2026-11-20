import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { ApplicationError } from "../../src/errors/application-error";
import {
  UnitNumberExistsError,
  type CreateUnitInput,
  type OrganizationsRepository,
  type OrganizationSummary,
  type UpdateOrganizationInput,
  type UpdateUnitInput,
  type UnitSummary,
} from "../../src/modules/organizations/repository";
import { createOrganizationsService } from "../../src/modules/organizations/service";

interface StoredOrganization extends OrganizationSummary {
  adminUserIds: string[];
  memberships: Map<string, Date | null>;
}

interface StoredUnit extends UnitSummary {
  organizationId: string;
}

class MemoryOrganizationsRepository implements OrganizationsRepository {
  readonly organizations = new Map<string, StoredOrganization>();
  readonly units = new Map<string, StoredUnit>();
  readonly referencedUnitIds = new Set<string>();
  readonly blockedOrganizationIds = new Set<string>();

  seedOrganization(
    id: string,
    name: string | null,
    adminUserIds: string[] = [],
  ): StoredOrganization {
    const organization: StoredOrganization = {
      id,
      name,
      address: null,
      adminUserIds,
      memberships: new Map(),
    };
    this.organizations.set(id, organization);
    return organization;
  }

  seedUnit(unit: StoredUnit): void {
    this.units.set(unit.id, unit);
  }

  private assertUnitNumberUniqueness(
    organizationId: string,
    number: string,
    exceptUnitId?: string,
  ): void {
    const duplicate = [...this.units.values()].find(
      (unit) =>
        unit.organizationId === organizationId &&
        unit.number === number &&
        unit.id !== exceptUnitId,
    );

    if (duplicate !== undefined) {
      throw new UnitNumberExistsError();
    }
  }

  private toSummary(unit: StoredUnit): UnitSummary {
    return {
      id: unit.id,
      organizationId: unit.organizationId,
      name: unit.name,
      number: unit.number,
    };
  }

  private isActiveMember(organization: StoredOrganization, userId: string): boolean {
    const validTo = organization.memberships.get(userId);
    return validTo === null || (validTo !== undefined && validTo.getTime() > Date.now());
  }

  listVisibleOrganizations(userId: string): Promise<OrganizationSummary[]> {
    const visible = [...this.organizations.values()].filter(
      (organization) =>
        organization.adminUserIds.includes(userId) ||
        this.isActiveMember(organization, userId),
    );
    return Promise.resolve(
      visible
        .sort((left, right) => {
          const leftName = left.name ?? "\uffff";
          const rightName = right.name ?? "\uffff";
          return leftName.localeCompare(rightName);
        })
        .map(({ adminUserIds: _adminUserIds, memberships: _memberships, ...summary }) => summary),
    );
  }

  async findVisibleOrganization(userId: string, organizationId: string) {
    const organization = this.organizations.get(organizationId);

    if (organization === undefined) {
      return null;
    }

    if (
      !organization.adminUserIds.includes(userId) &&
      !this.isActiveMember(organization, userId)
    ) {
      return null;
    }

    return {
      id: organization.id,
      name: organization.name,
      address: organization.address,
    };
  }

  async findOrganizationForAdmin(userId: string, organizationId: string) {
    const organization = this.organizations.get(organizationId);

    if (organization === undefined || !organization.adminUserIds.includes(userId)) {
      return null;
    }

    return {
      id: organization.id,
      name: organization.name,
      address: organization.address,
    };
  }

  listUnits(organizationId: string): Promise<UnitSummary[]> {
    const units = [...this.units.values()]
      .filter((unit) => unit.organizationId === organizationId)
      .sort((left, right) => {
        const leftKey = left.number ?? "\uffff";
        const rightKey = right.number ?? "\uffff";
        return leftKey.localeCompare(rightKey);
      });
    return Promise.resolve(units.map((unit) => this.toSummary(unit)));
  }

  async findUnit(unitId: string) {
    const unit = this.units.get(unitId);
    return unit === undefined ? null : this.toSummary(unit);
  }

  async createUnit(_actorUserId: string, input: CreateUnitInput) {
    this.assertUnitNumberUniqueness(input.organizationId, input.number);
    const unit: StoredUnit = {
      id: input.id,
      organizationId: input.organizationId,
      name: input.name,
      number: input.number,
    };
    this.units.set(unit.id, unit);
    return this.toSummary(unit);
  }

  async updateOrganization(
    _actorUserId: string,
    organizationId: string,
    input: UpdateOrganizationInput,
  ) {
    const organization = this.organizations.get(organizationId);

    if (organization === undefined) {
      return null;
    }

    if (input.name !== undefined) {
      organization.name = input.name;
    }
    if (input.address !== undefined) {
      organization.address = input.address;
    }

    return {
      id: organization.id,
      name: organization.name,
      address: organization.address,
    };
  }

  async updateUnit(
    _actorUserId: string,
    unitId: string,
    input: UpdateUnitInput,
  ) {
    const unit = this.units.get(unitId);

    if (unit === undefined) {
      return null;
    }

    if (input.number !== undefined) {
      this.assertUnitNumberUniqueness(unit.organizationId, input.number, unit.id);
      unit.number = input.number;
    }
    if (input.name !== undefined) {
      unit.name = input.name;
    }

    return this.toSummary(unit);
  }

  async deleteUnit(_actorUserId: string, unitId: string) {
    if (this.referencedUnitIds.has(unitId)) {
      return "referenced";
    }

    return this.units.delete(unitId) ? "deleted" : "not-found";
  }

  async deleteOrganization(_actorUserId: string, organizationId: string) {
    if (this.blockedOrganizationIds.has(organizationId)) {
      return "blocked";
    }

    return this.organizations.delete(organizationId) ? "deleted" : "not-found";
  }
}

function createFixture() {
  const repository = new MemoryOrganizationsRepository();
  const service = createOrganizationsService({
    repository,
    createId: randomUUID,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  return { repository, service };
}

test("switcher lists active memberships and admin roles, excluding closed memberships", async () => {
  const { repository, service } = createFixture();
  const adminOnly = repository.seedOrganization(randomUUID(), "Belvista", [
    "member-user",
  ]);
  const memberOrg = repository.seedOrganization(randomUUID(), "Corner Lofts");
  memberOrg.memberships.set("member-user", null);
  const closedOrg = repository.seedOrganization(randomUUID(), "Closed House");
  closedOrg.memberships.set("member-user", new Date("2025-01-01T00:00:00.000Z"));
  repository.seedOrganization(randomUUID(), "Unrelated", ["other-admin"]);

  const organizations = await service.listVisibleOrganizations("member-user");

  assert.deepEqual(
    organizations.map(({ id, name }) => ({ id, name })),
    [
      { id: adminOnly.id, name: "Belvista" },
      { id: memberOrg.id, name: "Corner Lofts" },
    ],
  );
});

test("a user can only view organizations they belong to", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(
    randomUUID(),
    "Atlas Tower",
    ["admin-user"],
  );
  organization.memberships.set("member-user", null);
  repository.seedOrganization(randomUUID(), "Unrelated");

  const detail = await service.getVisibleOrganization("member-user", organization.id);
  assert.equal(detail.id, organization.id);
  assert.deepEqual(detail.units, []);

  const strangerId = randomUUID();
  await assert.rejects(
    service.getVisibleOrganization(strangerId, organization.id),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );
});

test("directory units are ordered by number", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(randomUUID(), "Atlas Tower", [
    "admin-user",
  ]);
  const unitId = randomUUID();
  repository.seedUnit({
    id: randomUUID(),
    organizationId: organization.id,
    name: "Penthouse",
    number: "12",
  });
  repository.seedUnit({
    id: unitId,
    organizationId: organization.id,
    name: null,
    number: "3B",
  });
  repository.seedUnit({
    id: randomUUID(),
    organizationId: organization.id,
    name: "Studio",
    number: null,
  });

  const detail = await service.getVisibleOrganization("admin-user", organization.id);

  assert.deepEqual(
    detail.units.map((unit) => unit.number),
    ["12", "3B", null],
  );
});

test("an administrator can update their organization name and address", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(
    randomUUID(),
    "Atlas Tower",
    ["admin-user"],
  );

  const updated = await service.updateOrganization("admin-user", organization.id, {
    name: "Atlas Tower II",
    address: "1 Riverside Way",
  });

  assert.equal(updated.name, "Atlas Tower II");
  assert.equal(updated.address, "1 Riverside Way");
  assert.equal(
    repository.organizations.get(organization.id)?.name,
    "Atlas Tower II",
  );
  assert.equal(
    repository.organizations.get(organization.id)?.address,
    "1 Riverside Way",
  );
});

test("organization updates require administrator rights and hide missing organizations", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(randomUUID(), "Atlas Tower", [
    "admin-user",
  ]);
  organization.memberships.set("member-user", null);

  await assert.rejects(
    service.updateOrganization("member-user", organization.id, { name: "X" }),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );

  await assert.rejects(
    service.updateOrganization("admin-user", randomUUID(), { name: "X" }),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );
});

test("an administrator can create a unit and duplicate numbers conflict", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(randomUUID(), "Atlas Tower", [
    "admin-user",
  ]);
  organization.memberships.set("member-user", null);

  const unit = await service.createUnit("admin-user", organization.id, {
    number: "3B",
    name: "Blue",
  });
  assert.equal(unit.number, "3B");
  assert.equal(unit.organizationId, organization.id);

  await assert.rejects(
    service.createUnit("admin-user", organization.id, { number: "3B" }),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 409,
  );

  await assert.rejects(
    service.createUnit("member-user", organization.id, { number: "4A" }),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );

  const otherOrganization = repository.seedOrganization(
    randomUUID(),
    "Belvista",
    ["admin-user"],
  );
  const otherUnit = await service.createUnit("admin-user", otherOrganization.id, {
    number: "3B",
  });
  assert.equal(otherUnit.id !== unit.id, true);
});

test("an administrator can update a unit and duplicate renames conflict", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(randomUUID(), "Atlas Tower", [
    "admin-user",
  ]);
  const first = await service.createUnit("admin-user", organization.id, {
    number: "3B",
  });
  const second = await service.createUnit("admin-user", organization.id, {
    number: "4A",
  });

  const updated = await service.updateUnit("admin-user", first.id, {
    number: "4B",
    name: "Atrium",
  });
  assert.equal(updated.number, "4B");
  assert.equal(updated.name, "Atrium");

  await assert.rejects(
    service.updateUnit("admin-user", second.id, { number: "4B" }),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 409,
  );

  await assert.rejects(
    service.updateUnit("admin-user", randomUUID(), { number: "5C" }),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );
});

test("referenced units cannot be deleted and deletions hide from strangers", async () => {
  const { repository, service } = createFixture();
  const organization = repository.seedOrganization(randomUUID(), "Atlas Tower", [
    "admin-user",
    "other-admin",
  ]);
  const referenced = await service.createUnit("admin-user", organization.id, {
    number: "3B",
    name: "Blue",
  });
  const standalone = await service.createUnit("admin-user", organization.id, {
    number: "4A",
  });
  repository.referencedUnitIds.add(referenced.id);

  await assert.rejects(
    service.deleteUnit("admin-user", referenced.id),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 409,
  );

  await service.deleteUnit("admin-user", standalone.id);
  assert.equal(repository.units.has(standalone.id), false);

  await assert.rejects(
    service.deleteUnit("other-admin", randomUUID()),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );

  organization.adminUserIds.splice(0);
  await assert.rejects(
    service.deleteUnit("admin-user", referenced.id),
    (error: unknown) =>
      error instanceof ApplicationError && error.statusCode === 404,
  );
});
