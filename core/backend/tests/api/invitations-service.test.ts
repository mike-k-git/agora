import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { ApplicationError } from "../../src/errors/application-error";
import { createInvitationTokenService } from "../../src/modules/invitations/invitation-token";
import {
  PendingInviteExistsError,
  type ClaimInviteInput,
  type ClaimInviteResult,
  type CreateInviteInput,
  type InvitationsRepository,
  type InviteRecord,
  type MembershipRecord,
} from "../../src/modules/invitations/repository";
import { createInvitationsService } from "../../src/modules/invitations/service";
import type {
  DeleteUnitResult,
  OrganizationsRepository,
  UnitSummary,
} from "../../src/modules/organizations/repository";

const FIXED_NOW = new Date("2026-06-01T12:00:00.000Z");

class MemoryInvitationsRepository implements InvitationsRepository {
  readonly invites = new Map<string, InviteRecord>();
  readonly memberships = new Map<string, MembershipRecord>();

  seedInvite(invite: InviteRecord): void {
    this.invites.set(invite.tokenHash, invite);
  }

  private isPendingDuplicate(organizationId: string, email: string): boolean {
    return [...this.invites.values()].some(
      (invite) =>
        invite.organizationId === organizationId &&
        invite.email === email &&
        invite.status === "PENDING",
    );
  }

  async createInvite(input: CreateInviteInput): Promise<InviteRecord> {
    if (this.isPendingDuplicate(input.organizationId, input.email)) {
      throw new PendingInviteExistsError();
    }

    const invite: InviteRecord = {
      id: input.id,
      email: input.email,
      organizationId: input.organizationId,
      unitId: input.unitId,
      role: input.role,
      tokenHash: input.tokenHash,
      status: "PENDING",
      expiresAt: input.expiresAt,
      claimedByUserId: null,
      claimedAt: null,
      revokedAt: null,
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
    };
    this.invites.set(invite.tokenHash, invite);
    return invite;
  }

  async findInviteById(inviteId: string): Promise<InviteRecord | null> {
    return (
      [...this.invites.values()].find((invite) => invite.id === inviteId) ?? null
    );
  }

  async findInviteByTokenHash(tokenHash: string): Promise<InviteRecord | null> {
    return this.invites.get(tokenHash) ?? null;
  }

  async listInvites(organizationId: string): Promise<InviteRecord[]> {
    return [...this.invites.values()]
      .filter((invite) => invite.organizationId === organizationId)
      .sort((left, right) => {
        const leftTime = left.createdAt?.getTime() ?? 0;
        const rightTime = right.createdAt?.getTime() ?? 0;
        return rightTime - leftTime;
      });
  }

  async revokeInvite(inviteId: string, revokedAt: Date) {
    const invite = await this.findInviteById(inviteId);

    if (invite === null) {
      return "not-found";
    }

    if (invite.status === "CLAIMED") {
      return "claimed";
    }

    if (invite.status === "REVOKED") {
      return "already-revoked";
    }

    invite.status = "REVOKED";
    invite.revokedAt = revokedAt;
    invite.updatedAt = revokedAt;
    return "revoked";
  }

  async listMemberships(organizationId: string): Promise<MembershipRecord[]> {
    return [...this.memberships.values()]
      .filter((membership) => membership.organizationId === organizationId)
      .sort((left, right) =>
        (left.unitNumber ?? "\uffff").localeCompare(right.unitNumber ?? "\uffff"),
      );
  }

  async claimInvite(input: ClaimInviteInput): Promise<ClaimInviteResult> {
    const invite = this.invites.get(input.tokenHash);

    if (invite === undefined) {
      return { kind: "invalid" as const };
    }

    const existing = [...this.memberships.values()].some(
      (membership) =>
        membership.userId === input.userId &&
        membership.unitId === invite.unitId &&
        (membership.validTo === null ||
          membership.validTo === undefined ||
          membership.validTo.getTime() > input.now.getTime()),
    );

    if (existing) {
      return { kind: "already-member" as const };
    }

    if (
      invite.status !== "PENDING" ||
      invite.expiresAt.getTime() <= input.now.getTime()
    ) {
      return { kind: "unclaimable" as const };
    }

    invite.status = "CLAIMED";
    invite.claimedByUserId = input.userId;
    invite.claimedAt = input.now;
    invite.updatedAt = input.now;

    const membership: MembershipRecord = {
      id: input.membershipId,
      userId: input.userId,
      organizationId: invite.organizationId,
      unitId: invite.unitId,
      unitNumber: "3B",
      userEmail: "member@agora.test",
      accountActive: true,
      type: invite.role,
      validFrom: input.now,
      validTo: null,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.memberships.set(membership.id, membership);

    return { kind: "claimed", membership };
  }
}

class MemoryOrganizationsRepository implements OrganizationsRepository {
  readonly organizations = new Map<string, { admins: string[] }>();
  readonly units = new Map<string, { organizationId: string | null }>();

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

  async findUnit(unitId: string) {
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
    throw new Error("Not used by invitations tests");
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

function createFixture() {
  const invitationsRepository = new MemoryInvitationsRepository();
  const organizationsRepository = new MemoryOrganizationsRepository();
  const service = createInvitationsService({
    repository: invitationsRepository,
    organizations: organizationsRepository,
    tokens: createInvitationTokenService(),
    createId: randomUUID,
    now: () => FIXED_NOW,
  });
  return { invitationsRepository, organizationsRepository, service };
}

function isStatus(error: unknown, statusCode: number): boolean {
  return error instanceof ApplicationError && error.statusCode === statusCode;
}

const adminId = "admin-user";
const memberId = "member-user";

function seedScenario(): ReturnType<typeof createFixture> & {
  organizationId: string;
  unitId: string;
} {
  const fixture = createFixture();
  const organizationId = randomUUID();
  const unitId = randomUUID();
  fixture.organizationsRepository.seedAdminOrganization(organizationId, [
    adminId,
  ]);
  fixture.organizationsRepository.seedUnit(unitId, organizationId);
  return { ...fixture, organizationId, unitId };
}

test("an administrator can create an invite with a one-time claim token", async () => {
  const { service, invitationsRepository, organizationId, unitId } =
    seedScenario();

  const invite = await service.createInvite(adminId, organizationId, {
    email: "  Resident@Agora.Test ",
    unitId,
    role: "OWNER",
  });

  assert.match(invite.claimToken, /^[A-Za-z0-9_-]{43}$/u);
  assert.equal(invite.email, "resident@agora.test");
  assert.equal(invite.status, "PENDING");
  assert.equal(invite.role, "OWNER");
  assert.equal(invite.unitId, unitId);
  assert.equal(
    invite.expiresAt.getTime(),
    FIXED_NOW.getTime() + 604_800_000,
  );
  assert.equal(
    invitationsRepository.invites.get(invite.tokenHash)?.tokenHash,
    invite.tokenHash,
  );
  assert.notEqual(invite.tokenHash, invite.claimToken);
});

test("invite creation requires an organization administrator and a unit in that organization", async () => {
  const { service, organizationsRepository, organizationId, unitId } =
    seedScenario();
  const stranger = randomUUID();

  await assert.rejects(
    service.createInvite(stranger, organizationId, {
      email: "x@agora.test",
      unitId,
      role: "TENANT",
    }),
(error: unknown) => isStatus(error, 404),
  );

  await assert.rejects(
    service.createInvite(adminId, randomUUID(), {
      email: "x@agora.test",
      unitId,
      role: "TENANT",
    }),
(error: unknown) => isStatus(error, 404),
  );

  await assert.rejects(
    service.createInvite(adminId, organizationId, {
      email: "x@agora.test",
      unitId: randomUUID(),
      role: "TENANT",
    }),
(error: unknown) => isStatus(error, 404),
  );

  const otherOrganizationId = randomUUID();
  organizationsRepository.seedAdminOrganization(otherOrganizationId, [adminId]);
  const otherUnitId = randomUUID();
  organizationsRepository.seedUnit(otherUnitId, otherOrganizationId);

  await assert.rejects(
    service.createInvite(adminId, organizationId, {
      email: "x@agora.test",
      unitId: otherUnitId,
      role: "TENANT",
    }),
(error: unknown) => isStatus(error, 404),
  );
});

test("only one pending invite per email and organization is allowed", async () => {
  const { service, organizationsRepository, organizationId, unitId } =
    seedScenario();
  const otherOrganizationId = randomUUID();
  const otherUnitId = randomUUID();
  organizationsRepository.seedAdminOrganization(otherOrganizationId, [adminId]);
  organizationsRepository.seedUnit(otherUnitId, otherOrganizationId);

  await service.createInvite(adminId, organizationId, {
    email: "resident@agora.test",
    unitId,
    role: "OWNER",
  });

  await assert.rejects(
    service.createInvite(adminId, organizationId, {
      email: "RESIDENT@agora.test",
      unitId,
      role: "TENANT",
    }),
(error: unknown) => isStatus(error, 409),
  );

  const other = await service.createInvite(adminId, otherOrganizationId, {
    email: "resident@agora.test",
    unitId: otherUnitId,
    role: "OWNER",
  });
  assert.equal(other.status, "PENDING");
});

test("invites can be listed and revoked by administrators", async () => {
  const { service, invitationsRepository, organizationId, unitId } =
    seedScenario();
  const created = await service.createInvite(adminId, organizationId, {
    email: "resident@agora.test",
    unitId,
    role: "OWNER",
  });

  const invites = await service.listInvites(adminId, organizationId);
  assert.equal(invites.length, 1);

  await service.revokeInvite(adminId, created.id);
  assert.equal(
    invitationsRepository.invites.get(created.tokenHash)?.status,
    "REVOKED",
  );

  await service.revokeInvite(adminId, created.id);

  await assert.rejects(
    service.revokeInvite(randomUUID(), created.id),
(error: unknown) => isStatus(error, 404),
  );

  await assert.rejects(
    service.listInvites(randomUUID(), organizationId),
(error: unknown) => isStatus(error, 404),
  );
});

test("claiming a valid invite creates the membership", async () => {
  const { service, invitationsRepository, organizationId, unitId } =
    seedScenario();
  const created = await service.createInvite(adminId, organizationId, {
    email: "member@agora.test",
    unitId,
    role: "OWNER",
  });

  const membership = await service.claimInvite(memberId, created.claimToken);

  assert.equal(membership.organizationId, organizationId);
  assert.equal(membership.unitId, unitId);
  assert.equal(membership.type, "OWNER");
  assert.equal(membership.userId, memberId);
  assert.equal(membership.validTo, null);
  assert.equal(membership.validFrom?.getTime(), FIXED_NOW.getTime());
  assert.equal(
    invitationsRepository.invites.get(created.tokenHash)?.status,
    "CLAIMED",
  );
  assert.equal(
    invitationsRepository.invites.get(created.tokenHash)?.claimedByUserId,
    memberId,
  );

  await assert.rejects(
    service.claimInvite(memberId, created.claimToken),
(error: unknown) => isStatus(error, 409),
  );
});

test("claiming rejects invalid, unknown, expired, and revoked tokens", async () => {
  const { service, invitationsRepository, organizationId, unitId } =
    seedScenario();
  const created = await service.createInvite(adminId, organizationId, {
    email: "member@agora.test",
    unitId,
    role: "TENANT",
  });
  const revoked = await service.createInvite(adminId, organizationId, {
    email: "revoked@agora.test",
    unitId,
    role: "TENANT",
  });
  await service.revokeInvite(adminId, revoked.id);

  const expiredInvite = await service.createInvite(adminId, organizationId, {
    email: "expired@agora.test",
    unitId,
    role: "TENANT",
  });
  const expired = invitationsRepository.invites.get(expiredInvite.tokenHash);
  assert.ok(expired);
  expired.expiresAt = new Date(FIXED_NOW.getTime() - 1);

  await assert.rejects(
    service.claimInvite(memberId, "short-token"),
(error: unknown) => isStatus(error, 400),
  );

  await assert.rejects(
    service.claimInvite(memberId, "A".repeat(43)),
(error: unknown) => isStatus(error, 400),
  );

  await assert.rejects(
    service.claimInvite(memberId, expiredInvite.claimToken),
(error: unknown) => isStatus(error, 409),
  );

  await assert.rejects(
    service.claimInvite(memberId, revoked.claimToken),
(error: unknown) => isStatus(error, 409),
  );
});

test("claiming is rejected when the user already holds an active membership for the unit", async () => {
  const { service, invitationsRepository, organizationId, unitId } =
    seedScenario();
  const first = await service.createInvite(adminId, organizationId, {
    email: "member@agora.test",
    unitId,
    role: "OWNER",
  });
  const second = await service.createInvite(adminId, organizationId, {
    email: "other@agora.test",
    unitId,
    role: "OWNER",
  });
  await service.claimInvite(memberId, first.claimToken);

  const secondInvite = invitationsRepository.invites.get(second.tokenHash);
  assert.ok(secondInvite);

  await assert.rejects(
    service.claimInvite(memberId, second.claimToken),
(error: unknown) => isStatus(error, 409),
  );
  assert.equal(secondInvite.status, "PENDING");
});

test("claimed invites cannot be revoked", async () => {
  const { service, organizationId, unitId } = seedScenario();
  const created = await service.createInvite(adminId, organizationId, {
    email: "member@agora.test",
    unitId,
    role: "OWNER",
  });
  await service.claimInvite(memberId, created.claimToken);

  await assert.rejects(
    service.revokeInvite(adminId, created.id),
(error: unknown) => isStatus(error, 409),
  );
});

test("administrators can list memberships with unit and user details", async () => {
  const { service, organizationId, unitId } = seedScenario();
  await service.createInvite(adminId, organizationId, {
    email: "member@agora.test",
    unitId,
    role: "OWNER",
  });
  const claimed = await service.createInvite(adminId, organizationId, {
    email: "other@agora.test",
    unitId,
    role: "TENANT",
  });
  await service.claimInvite(memberId, claimed.claimToken);

  const memberships = await service.listMemberships(adminId, organizationId);

  assert.equal(memberships.length, 1);
  assert.equal(memberships[0]?.type, "TENANT");
  assert.equal(memberships[0]?.userEmail, "member@agora.test");
  assert.equal(memberships[0]?.unitNumber, "3B");

  await assert.rejects(
    service.listMemberships(randomUUID(), organizationId),
(error: unknown) => isStatus(error, 404),
  );
});