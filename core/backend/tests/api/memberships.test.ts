import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app";
import type { AuthService } from "../../src/modules/auth/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import {
  ActiveMembershipExistsError,
  type CreateMembershipInput,
  type MembershipsRepository,
  type MembershipSummary,
  type UpdateMembershipResult,
} from "../../src/modules/memberships/repository";
import { createMembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";

import type { OrganizationsRepository } from "../../src/modules/organizations/repository";
import type { OrganizationsService } from "../../src/modules/organizations/service";

const FIXED_NOW = new Date("2026-06-01T12:00:00.000Z");

const unusedOrganizationRequests: OrganizationRequestsService = {
  async createRequest() {
    throw new Error("OrganizationRequests should not be used by memberships tests");
  },
  async listOwnRequests() {
    throw new Error("Requester history should not be used by this test");
  },
  async withdrawOwnRequest() {
    throw new Error("Requester history should not be used by this test");
  },
  async listRequests() {
    throw new Error("OrganizationRequests should not be used by memberships tests");
  },
  async reviewRequest() {
    throw new Error("OrganizationRequests should not be used by memberships tests");
  },
};

const unusedAuth: AuthService = {
  async updateCurrentUser() { throw new Error("Not used by this test"); },
  async register() {
    throw new Error("Auth should not be used by memberships tests");
  },
  async login() {
    throw new Error("Auth should not be used by memberships tests");
  },
  async refresh() {
    throw new Error("Auth should not be used by memberships tests");
  },
  async logout() {
    throw new Error("Auth should not be used by memberships tests");
  },
  async verifyAccessToken(token) {
    return token;
  },
  async getCurrentUser(userId) {
    return {
      id: userId,
      name: null,
      firstName: null,
      lastName: null,
      email: "memberships@example.com",
      organizations: [],
    };
  },
  async eraseAccount() {
    throw new Error("Auth should not be used by memberships tests");
  },
};

const unusedOrganizations: OrganizationsService = {
  async listVisibleOrganizations() {
    throw new Error("Organizations should not be used by memberships tests");
  },
  async getVisibleOrganization() {
    throw new Error("Organizations should not be used by memberships tests");
  },
  async updateOrganization() {
    throw new Error("Organizations should not be used by memberships tests");
  },
  async createUnit() {
    throw new Error("Organizations should not be used by memberships tests");
  },
  async updateUnit() {
    throw new Error("Organizations should not be used by memberships tests");
  },
  async deleteUnit() {
    throw new Error("Organizations should not be used by memberships tests");
  },
  async deleteOrganization() {
    throw new Error("Organizations should not be used by memberships tests");
  },
};

const unusedInvitations: InvitationsService = {
  async createInvite() {
    throw new Error("Invitations should not be used by memberships tests");
  },
  async listInvites() {
    throw new Error("Invitations should not be used by memberships tests");
  },
  async revokeInvite() {
    throw new Error("Invitations should not be used by memberships tests");
  },
  async claimInvite() {
    throw new Error("Invitations should not be used by memberships tests");
  },
  async listMemberships() {
    throw new Error("Invitations should not be used by memberships tests");
  },
};

class MemoryMembershipsRepository implements MembershipsRepository {
  readonly memberships = new Map<string, MembershipSummary>();
  readonly existingUsers = new Set<string>();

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
  async createUnit(): Promise<{ id: string; organizationId: string | null; name: string | null; number: string | null }> {
    throw new Error("Not used by memberships tests");
  }
  async updateOrganization() {
    return null;
  }
  async updateUnit() {
    return null;
  }
  async deleteUnit(): Promise<"deleted" | "not-found" | "referenced"> {
    return "not-found";
  }
  async deleteOrganization(): Promise<"not-found"> {
    return "not-found";
  }
}

interface TestContext {
  app: FastifyInstance;
  adminId: string;
  residentId: string;
  organizationId: string;
  unitId: string;
  memberships: MemoryMembershipsRepository;
}

async function withTestApp(
  callback: (context: TestContext) => Promise<void>,
): Promise<void> {
  const memberships = new MemoryMembershipsRepository();
  const organizations = new MemoryOrganizationsRepository();
  const adminId = randomUUID();
  const residentId = randomUUID();
  const organizationId = randomUUID();
  const unitId = randomUUID();
  organizations.seedAdminOrganization(organizationId, [adminId]);
  organizations.seedUnit(unitId, organizationId);
  memberships.seedUser(residentId);

  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: createMembershipsService({
      repository: memberships,
      organizations,
      now: () => FIXED_NOW,
    }),
    organizationRequests: unusedOrganizationRequests,
    database: { async ping(): Promise<void> {} },
    documentationEnabled: false,
    logger: false,
  });
  await app.ready();

  try {
    await callback({
      app,
      adminId,
      residentId,
      organizationId,
      unitId,
      memberships,
    });
  } finally {
    await app.close();
  }
}

function bearer(userId: string): { authorization: string } {
  return { authorization: `Bearer ${userId}` };
}

test("membership endpoints require a bearer token", async () => {
  await withTestApp(async ({ app, organizationId }) => {
    const requests = [
      {
        method: "POST",
        url: `/organizations/${organizationId}/memberships`,
        payload: { userId: randomUUID(), unitId: randomUUID(), role: "OWNER" },
      },
      {
        method: "PATCH",
        url: `/memberships/${randomUUID()}`,
        payload: { role: "TENANT" },
      },
    ];

    for (const request of requests) {
      const response = await app.inject({
        method: request.method as "POST",
        url: request.url,
        payload: request.payload,
      });

      assert.equal(response.statusCode, 401, request.url);
      assert.equal(
        response.headers["www-authenticate"],
        'Bearer realm="agora-core"',
      );
    }
  });
});

test("an administrator assigns a user to a unit", async () => {
  await withTestApp(
    async ({ app, adminId, residentId, organizationId, unitId }) => {
      const response = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/memberships`,
        headers: bearer(adminId),
        payload: { userId: residentId, unitId, role: "OWNER" },
      });

      assert.equal(response.statusCode, 201);
      const membership = response.json();
      assert.equal(membership.unitId, unitId);
      assert.equal(membership.unitNumber, "3B");
      assert.equal(membership.userEmail, "resident@agora.test");
      assert.equal(membership.type, "OWNER");
      assert.equal(membership.validTo, null);
      assert.equal(typeof membership.validFrom, "string");
    },
  );
});

test("assignment validates the body and hides foreign units", async () => {
  await withTestApp(async ({ app, adminId, organizationId, unitId }) => {
    const headers = bearer(adminId);

    for (const payload of [
      { userId: "not-a-uuid", unitId, role: "OWNER" },
      { userId: randomUUID(), role: "OWNER" },
      { userId: randomUUID(), unitId },
      { userId: randomUUID(), unitId, role: "SUPERVISOR" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/memberships`,
        headers,
        payload,
      });

      assert.equal(response.statusCode, 400, JSON.stringify(payload));
    }

    const unknownUserResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/memberships`,
      headers,
      payload: { userId: randomUUID(), unitId, role: "OWNER" },
    });
    assert.equal(unknownUserResponse.statusCode, 404);
    assert.equal(unknownUserResponse.json().detail, "The user was not found.");

    const foreignUnitResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/memberships`,
      headers,
      payload: { userId: randomUUID(), unitId: randomUUID(), role: "OWNER" },
    });
    assert.equal(foreignUnitResponse.statusCode, 404);

    const strangerResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/memberships`,
      headers: bearer(randomUUID()),
      payload: { userId: randomUUID(), unitId, role: "OWNER" },
    });
    assert.equal(strangerResponse.statusCode, 404);
  });
});

test("assigning a duplicate active membership conflicts", async () => {
  await withTestApp(
    async ({ app, adminId, residentId, organizationId, unitId }) => {
      const headers = bearer(adminId);

      await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/memberships`,
        headers,
        payload: { userId: residentId, unitId, role: "OWNER" },
      });

      const duplicateResponse = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/memberships`,
        headers,
        payload: { userId: residentId, unitId, role: "TENANT" },
      });

      assert.equal(duplicateResponse.statusCode, 409);
      assert.equal(
        duplicateResponse.json().detail,
        "You already hold an active membership for this unit.",
      );
    },
  );
});

test("an administrator updates a membership role and ends it", async () => {
  await withTestApp(
    async ({ app, adminId, residentId, organizationId, unitId }) => {
      const created = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/memberships`,
        headers: bearer(adminId),
        payload: { userId: residentId, unitId, role: "OWNER" },
      });
      const membershipId = created.json().id;

      const roleResponse = await app.inject({
        method: "PATCH",
        url: `/memberships/${membershipId}`,
        headers: bearer(adminId),
        payload: { role: "TENANT" },
      });
      assert.equal(roleResponse.statusCode, 200);
      assert.equal(roleResponse.json().type, "TENANT");

      const endResponse = await app.inject({
        method: "PATCH",
        url: `/memberships/${membershipId}`,
        headers: bearer(adminId),
        payload: { validTo: "2026-12-31T23:00:00.000Z" },
      });
      assert.equal(endResponse.statusCode, 200);
      assert.equal(endResponse.json().validTo, "2026-12-31T23:00:00.000Z");

      const emptyResponse = await app.inject({
        method: "PATCH",
        url: `/memberships/${membershipId}`,
        headers: bearer(adminId),
        payload: {},
      });
      assert.equal(emptyResponse.statusCode, 400);

      const strangerResponse = await app.inject({
        method: "PATCH",
        url: `/memberships/${membershipId}`,
        headers: bearer(randomUUID()),
        payload: { role: "OWNER" },
      });
      assert.equal(strangerResponse.statusCode, 404);

      const missingResponse = await app.inject({
        method: "PATCH",
        url: `/memberships/${randomUUID()}`,
        headers: bearer(adminId),
        payload: { role: "OWNER" },
      });
      assert.equal(missingResponse.statusCode, 404);
    },
  );
});

test("OpenAPI documents the membership surface", async () => {
  const memberships = new MemoryMembershipsRepository();
  const organizations = new MemoryOrganizationsRepository();
  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: createMembershipsService({
      repository: memberships,
      organizations,
      now: () => FIXED_NOW,
    }),
    organizationRequests: unusedOrganizationRequests,
    database: { async ping(): Promise<void> {} },
    documentationEnabled: true,
    logger: false,
  });
  await app.ready();

  try {
    const schema = app.swagger();

    assert.ok(
      schema.paths?.["/organizations/{organizationId}/memberships"]?.post,
    );
    assert.ok(schema.paths?.["/memberships/{membershipId}"]?.patch);
    assert.deepEqual(
      schema.paths?.["/organizations/{organizationId}/memberships"]?.post
        ?.security,
      [{ CoreAccessToken: [] }],
    );
    assert.ok(
      schema.paths?.["/organizations/{organizationId}/memberships"]?.post
        ?.responses?.["409"],
    );
  } finally {
    await app.close();
  }
});
