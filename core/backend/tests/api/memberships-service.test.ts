import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { ApplicationError } from "../../src/errors/application-error";
import {
  ActiveMembershipExistsError,
  type CreateMembershipInput,
  type MembershipsRepository,
  type MembershipSummary,
  type UpdateMembershipResult,
} from "../../src/modules/memberships/repository";
import { createMembershipsService } from "../../src/modules/memberships/service";
import type {
  DeleteUnitResult,
  OrganizationsRepository,
  UnitSummary,
} from "../../src/modules/organizations/repository";

const FIXED_NOW = new Date("2026-06-01T12:00:00.000Z");

const adminId = randomUUID();

class MemoryMembershipsRepository implements MembershipsRepository {
  readonly memberships = new Map<string, MembershipSummary>();
  readonly existingUsers = new Set<string>();

  seedMembership(membership: MembershipSummary): void {
    this.memberships.set(membership.id, membership);
  }

  seedUser(userId: string): void {
    this.existingUsers.add(userId);
  }

  private hasActiveMembership(userId: string, unitId: string): boolean {
    return [...this.memberships.values()].some(
      (membership) =>
        membership.userId === userId &&
        membership.unitId === unitId &&
        (membership.validTo === null ||
          membership.validTo.getTime() > FIXED_NOW.getTime()),
    );
  }

  async createMembership(input: CreateMembershipInput): Promise<MembershipSummary> {
    if (this.hasActiveMembership(input.userId, input.unitId)) {
      throw new ActiveMembershipExistsError();
    }

    const membership: MembershipSummary = {
      id: input.id,
      userId: input.userId,
      organizationId: input.organizationId,
      unitId: input.unitId,
      unitNumber: "3B",
      userEmail: "resident@agora.test",
      accountActive: true,
      type: input.type,
      validFrom: input.validFrom,
      validTo: input.validTo,
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
    };
    this.memberships.set(membership.id, membership);
    return membership;
  }

  async findMembershipById(membershipId: string): Promise<MembershipSummary | null> {
    return this.memberships.get(membershipId) ?? null;
  }

  async updateMembership(
    _actorUserId: string,
    membershipId: string,
    input: { type?: "OWNER" | "TENANT"; validTo?: Date | null; updatedAt: Date },
  ): Promise<UpdateMembershipResult> {
    const membership = this.memberships.get(membershipId);

    if (membership === undefined) {
      return { kind: "not-found" };
    }

    if (
      input.validTo === null &&
      this.hasActiveMembership(membership.userId ?? "", membership.unitId ?? "")
    ) {
      throw new ActiveMembershipExistsError();
    }

    if (input.type !== undefined) {
      membership.type = input.type;
    }
    if (input.validTo !== undefined) {
      membership.validTo = input.validTo;
    }
    membership.updatedAt = input.updatedAt;

    return { kind: "updated", membership };
  }

  async userExists(userId: string): Promise<boolean> {
    return this.existingUsers.has(userId);
  }
}

class MemoryOrganizationsRepository implements OrganizationsRepository {
  readonly organizations = new Map<string, { admins: string[] }>();
  readonly units = new Map<string, { organizationId: string }>();

  seedAdminOrganization(id: string, adminUserIds: string[]): void {
    this.organizations.set(id, { admins: adminUserIds });
  }

  seedUnit(id: string, organizationId: string): void {
    this.units.set(id, { organizationId });
  }

  async findOrganizationForAdmin(userId: string, organizationId: string) {
    const organization = this.organizations.get(organizationId);
    if (organization === undefined || !organization.admins.includes(userId)) {
      return null;
    }
    return { id: organizationId, name: "Atlas Tower", address: null };
  }

  async findUnit(unitId: string): Promise<UnitSummary | null> {
    const unit = this.units.get(unitId);
    if (unit === undefined) {
      return null;
    }
    return {
      id: unitId,
      organizationId: unit.organizationId,
      name: null,
      number: "3B",
    };
  }

  async listVisibleOrganizations() {
    return [];
  }
  async findVisibleOrganization() {
    return null;
  }
  async listUnits() {
    return [];
  }
  async createUnit(): Promise<UnitSummary> {
    throw new Error("Not used by memberships tests");
  }
  async updateOrganization() {
    return null;
  }
  async updateUnit() {
    return null;
  }
  async deleteUnit(): Promise<DeleteUnitResult> {
    return "not-found";
  }
  async deleteOrganization(): Promise<"not-found"> {
    return "not-found";
  }
}

interface Scenario {
  service: ReturnType<typeof createMembershipsService>;
  membershipsRepository: MemoryMembershipsRepository;
  organizationsRepository: MemoryOrganizationsRepository;
  organizationId: string;
  unitId: string;
}

function seedScenario(): Scenario {
  const membershipsRepository = new MemoryMembershipsRepository();
  const organizationsRepository = new MemoryOrganizationsRepository();
  const organizationId = randomUUID();
  const unitId = randomUUID();
  organizationsRepository.seedAdminOrganization(organizationId, [adminId]);
  organizationsRepository.seedUnit(unitId, organizationId);

  return {
    service: createMembershipsService({
      repository: membershipsRepository,
      organizations: organizationsRepository,
      now: () => FIXED_NOW,
    }),
    membershipsRepository,
    organizationsRepository,
    organizationId,
    unitId,
  };
}

function expectStatus(error: unknown, statusCode: number): boolean {
  assert.ok(error instanceof ApplicationError);
  assert.equal(error.statusCode, statusCode);
  return true;
}

test("an administrator can assign a user to a unit", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);

  const membership = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "OWNER",
  });

  assert.equal(membership.unitId, unitId);
  assert.equal(membership.type, "OWNER");
  assert.equal(membership.validTo, null);
  assert.equal(membership.validFrom?.getTime(), FIXED_NOW.getTime());
  assert.equal(membership.userEmail, "resident@agora.test");
});

test("assignment requires an organization administrator", async () => {
  const { service, organizationId, unitId } = seedScenario();
  const residentId = randomUUID();

  await assert.rejects(
    service.assignMembership(randomUUID(), organizationId, {
      userId: residentId,
      unitId,
      role: "TENANT",
    }),
    (error: unknown) => expectStatus(error, 404),
  );
});

test("assignment rejects unknown users", async () => {
  const { service, organizationId, unitId } = seedScenario();

  await assert.rejects(
    service.assignMembership(adminId, organizationId, {
      userId: randomUUID(),
      unitId,
      role: "TENANT",
    }),
    (error: unknown) => {
      expectStatus(error, 404);
      return error instanceof ApplicationError &&
        error.message === "The user was not found.";
    },
  );
});

test("assignment rejects units outside the organization", async () => {
  const { service, membershipsRepository, organizationsRepository, organizationId } =
    seedScenario();
  const residentId = randomUUID();
  const foreignUnitId = randomUUID();
  organizationsRepository.seedUnit(foreignUnitId, randomUUID());
  membershipsRepository.seedUser(residentId);

  await assert.rejects(
    service.assignMembership(adminId, organizationId, {
      userId: residentId,
      unitId: foreignUnitId,
      role: "TENANT",
    }),
    (error: unknown) => expectStatus(error, 404),
  );
});

test("a user cannot hold two active memberships for one unit", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);

  await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "OWNER",
  });

  await assert.rejects(
    service.assignMembership(adminId, organizationId, {
      userId: residentId,
      unitId,
      role: "TENANT",
    }),
    (error: unknown) => expectStatus(error, 409),
  );
});

test("a future-ended membership still blocks a duplicate assignment", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);

  const first = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "OWNER",
  });
  await service.updateMembership(adminId, first.id, {
    validTo: new Date("2026-06-02T12:00:00.000Z"),
  });

  await assert.rejects(
    service.assignMembership(adminId, organizationId, {
      userId: residentId,
      unitId,
      role: "TENANT",
    }),
    (error: unknown) => expectStatus(error, 409),
  );
});

test("an administrator can change a membership role", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);
  const membership = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "OWNER",
  });

  const updated = await service.updateMembership(adminId, membership.id, {
    role: "TENANT",
  });

  assert.equal(updated.type, "TENANT");
  assert.equal(updated.updatedAt?.getTime(), FIXED_NOW.getTime());
});

test("an administrator can end a membership", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);
  const membership = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "TENANT",
  });

  const ended = await service.updateMembership(adminId, membership.id, {
    validTo: FIXED_NOW,
  });

  assert.equal(ended.validTo?.getTime(), FIXED_NOW.getTime());

  const reassigned = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "OWNER",
  });
  assert.equal(reassigned.type, "OWNER");
});

test("reactivating a membership conflicts with an active one", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);
  const first = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "TENANT",
  });
  await service.updateMembership(adminId, first.id, {
    validTo: FIXED_NOW,
  });
  const second = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "OWNER",
  });
  assert.equal(second.type, "OWNER");

  await assert.rejects(
    service.updateMembership(adminId, first.id, { validTo: null }),
    (error: unknown) => expectStatus(error, 409),
  );
});

test("updating a missing membership reports not found", async () => {
  const { service } = seedScenario();

  await assert.rejects(
    service.updateMembership(adminId, randomUUID(), { role: "TENANT" }),
    (error: unknown) => expectStatus(error, 404),
  );
});

test("updating a membership requires an administrator of its organization", async () => {
  const { service, membershipsRepository, organizationId, unitId } =
    seedScenario();
  const residentId = randomUUID();
  membershipsRepository.seedUser(residentId);
  const membership = await service.assignMembership(adminId, organizationId, {
    userId: residentId,
    unitId,
    role: "TENANT",
  });

  await assert.rejects(
    service.updateMembership(randomUUID(), membership.id, { role: "OWNER" }),
    (error: unknown) => expectStatus(error, 404),
  );
});
