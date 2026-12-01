import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app";
import type { AuthService } from "../../src/modules/auth/service";
import { createInvitationTokenService } from "../../src/modules/invitations/invitation-token";
import type { MembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";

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
import type { OrganizationsService } from "../../src/modules/organizations/service";

const unusedOrganizations: OrganizationsService = {
  async listVisibleOrganizations() {
    throw new Error("Organizations should not be used by invitations tests");
  },
  async getVisibleOrganization() {
    throw new Error("Organizations should not be used by invitations tests");
  },
  async updateOrganization() {
    throw new Error("Organizations should not be used by invitations tests");
  },
  async createUnit() {
    throw new Error("Organizations should not be used by invitations tests");
  },
  async updateUnit() {
    throw new Error("Organizations should not be used by invitations tests");
  },
  async deleteUnit() {
    throw new Error("Organizations should not be used by invitations tests");
  },
  async deleteOrganization() {
    throw new Error("Organizations should not be used by invitations tests");
  },
};

const unusedOrganizationRequests: OrganizationRequestsService = {
  async createRequest() {
    throw new Error("OrganizationRequests should not be used by invitations tests");
  },
  async listOwnRequests() {
    throw new Error("Requester history should not be used by this test");
  },
  async withdrawOwnRequest() {
    throw new Error("Requester history should not be used by this test");
  },
  async listRequests() {
    throw new Error("OrganizationRequests should not be used by invitations tests");
  },
  async reviewRequest() {
    throw new Error("OrganizationRequests should not be used by invitations tests");
  },
};

const unusedMemberships: MembershipsService = {
  async assignMembership() {
    throw new Error("Memberships should not be used by invitations tests");
  },
  async updateMembership() {
    throw new Error("Memberships should not be used by invitations tests");
  },
};

class MemoryInvitationsRepository implements InvitationsRepository {
  readonly invites = new Map<string, InviteRecord>();
  readonly memberships = new Map<string, MembershipRecord>();

  seedInvite(invite: InviteRecord): void {
    this.invites.set(invite.tokenHash, invite);
  }

  async createInvite(input: CreateInviteInput): Promise<InviteRecord> {
    const duplicate = [...this.invites.values()].some(
      (invite) =>
        invite.organizationId === input.organizationId &&
        invite.email === input.email &&
        invite.status === "PENDING",
    );

    if (duplicate) {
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
      [...this.invites.values()].find((invite) => invite.id === inviteId) ??
      null
    );
  }

  async findInviteByTokenHash(tokenHash: string): Promise<InviteRecord | null> {
    return this.invites.get(tokenHash) ?? null;
  }

  async listInvites(organizationId: string): Promise<InviteRecord[]> {
    return [...this.invites.values()].filter(
      (invite) => invite.organizationId === organizationId,
    );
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
    return [...this.memberships.values()].filter(
      (membership) => membership.organizationId === organizationId,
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
        (membership.validTo === null || membership.validTo === undefined),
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
      userEmail: "resident@agora.test",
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

const unusedAuth: AuthService = {
  async updateCurrentUser() { throw new Error("Not used by this test"); },
  async register() {
    throw new Error("Auth should not be used by invitations tests");
  },
  async login() {
    throw new Error("Auth should not be used by invitations tests");
  },
  async refresh() {
    throw new Error("Auth should not be used by invitations tests");
  },
  async logout() {
    throw new Error("Auth should not be used by invitations tests");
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
      email: "invitations@example.com",
      organizations: [],
    };
  },
  async eraseAccount() {
    throw new Error("Auth should not be used by invitations tests");
  },
};

interface TestContext {
  app: FastifyInstance;
  adminId: string;
  memberId: string;
  organizationId: string;
  unitId: string;
  invites: MemoryInvitationsRepository;
}

async function withTestApp(
  callback: (context: TestContext) => Promise<void>,
): Promise<void> {
  const invites = new MemoryInvitationsRepository();
  const organizations = new MemoryOrganizationsRepository();
  const adminId = randomUUID();
  const memberId = randomUUID();
  const organizationId = randomUUID();
  const unitId = randomUUID();
  organizations.seedAdminOrganization(organizationId, [adminId]);
  organizations.seedUnit(unitId, organizationId);

  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: createInvitationsService({
      repository: invites,
      organizations,
      tokens: createInvitationTokenService(),
    }),
    memberships: unusedMemberships,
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
      memberId,
      organizationId,
      unitId,
      invites,
    });
  } finally {
    await app.close();
  }
}

function bearer(userId: string): { authorization: string } {
  return { authorization: `Bearer ${userId}` };
}

test("invitation endpoints require a bearer token", async () => {
  await withTestApp(async ({ app, organizationId }) => {
    const requests = [
      {
        method: "POST",
        url: `/organizations/${organizationId}/invites`,
        payload: { email: "x@agora.test", unitId: randomUUID(), role: "OWNER" },
      },
      { method: "GET", url: `/organizations/${organizationId}/invites` },
      { method: "DELETE", url: `/invites/${randomUUID()}` },
      { method: "POST", url: "/invites/claim", payload: { token: "A".repeat(43) } },
      {
        method: "GET",
        url: `/organizations/${organizationId}/memberships`,
      },
    ];

    for (const request of requests) {
      const response = await app.inject({
        method: request.method as "GET",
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

test("an administrator can invite, list, and revoke an invitation", async () => {
  await withTestApp(
    async ({ app, adminId, organizationId, unitId }) => {
      const createResponse = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/invites`,
        headers: bearer(adminId),
        payload: { email: "Resident@Agora.Test", unitId, role: "OWNER" },
      });

      assert.equal(createResponse.statusCode, 201);
      const created = createResponse.json();
      assert.equal(created.email, "resident@agora.test");
      assert.equal(created.status, "PENDING");
      assert.equal(created.role, "OWNER");
      assert.match(created.claimToken, /^[A-Za-z0-9_-]{43}$/u);
      assert.equal(typeof created.expiresAt, "string");

      const listResponse = await app.inject({
        method: "GET",
        url: `/organizations/${organizationId}/invites`,
        headers: bearer(adminId),
      });
      assert.equal(listResponse.statusCode, 200);
      assert.equal(listResponse.json().length, 1);
      assert.equal("claimToken" in listResponse.json()[0], false);

      const revokeResponse = await app.inject({
        method: "DELETE",
        url: `/invites/${created.id}`,
        headers: bearer(adminId),
      });
      assert.equal(revokeResponse.statusCode, 204);

      const revokeAgainResponse = await app.inject({
        method: "DELETE",
        url: `/invites/${created.id}`,
        headers: bearer(adminId),
      });
      assert.equal(revokeAgainResponse.statusCode, 204);
    },
  );
});

test("2.7-A: a revoked invitation cannot create a membership through the claim route", async () => {
  await withTestApp(async ({ app, adminId, memberId, organizationId, unitId }) => {
    const created = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/invites`,
      headers: bearer(adminId),
      payload: { email: "resident@agora.test", unitId, role: "OWNER" },
    });
    assert.equal(created.statusCode, 201);
    const { id, claimToken } = created.json();

    const revoked = await app.inject({
      method: "DELETE",
      url: `/invites/${id}`,
      headers: bearer(adminId),
    });
    assert.equal(revoked.statusCode, 204);

    const claim = await app.inject({
      method: "POST",
      url: "/invites/claim",
      headers: bearer(memberId),
      payload: { token: claimToken },
    });
    assert.equal(claim.statusCode, 409);
    assert.deepEqual(claim.json(), { detail: "The invite is no longer claimable." });

    const memberships = await app.inject({
      method: "GET",
      url: `/organizations/${organizationId}/memberships`,
      headers: bearer(adminId),
    });
    assert.equal(memberships.statusCode, 200);
    assert.deepEqual(memberships.json(), []);
  });
});

test("invite creation validates the body and hides foreign units", async () => {
  await withTestApp(async ({ app, adminId, organizationId, unitId }) => {
    const headers = bearer(adminId);

    for (const payload of [
      { email: "not-an-email", unitId, role: "OWNER" },
      { email: "x@agora.test", role: "OWNER" },
      { email: "x@agora.test", unitId, role: "SUPERVISOR" },
      { email: "x@agora.test", unitId },
      { unitId, role: "OWNER" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/invites`,
        headers,
        payload,
      });

      assert.equal(response.statusCode, 400, JSON.stringify(payload));
    }

    const foreignUnitResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/invites`,
      headers,
      payload: { email: "x@agora.test", unitId: randomUUID(), role: "OWNER" },
    });
    assert.equal(foreignUnitResponse.statusCode, 404);

    const stranger = randomUUID();
    const strangerResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/invites`,
      headers: bearer(stranger),
      payload: { email: "x@agora.test", unitId, role: "OWNER" },
    });
    assert.equal(strangerResponse.statusCode, 404);
  });
});

test("a duplicate pending invite conflicts", async () => {
  await withTestApp(async ({ app, adminId, organizationId, unitId }) => {
    const headers = bearer(adminId);

    await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/invites`,
      headers,
      payload: { email: "resident@agora.test", unitId, role: "OWNER" },
    });

    const duplicateResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/invites`,
      headers,
      payload: { email: "resident@agora.test", unitId, role: "TENANT" },
    });
    assert.equal(duplicateResponse.statusCode, 409);
    assert.equal(
      duplicateResponse.json().detail,
      "A pending invite already exists for this email in the organization.",
    );
  });
});

test("a member claims an invite and receives their membership", async () => {
  await withTestApp(async ({ app, adminId, memberId, organizationId, unitId }) => {
    const created = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/invites`,
      headers: bearer(adminId),
      payload: { email: "resident@agora.test", unitId, role: "OWNER" },
    });
    const invite = created.json();

    const claimResponse = await app.inject({
      method: "POST",
      url: "/invites/claim",
      headers: bearer(memberId),
      payload: { token: invite.claimToken },
    });

    assert.equal(claimResponse.statusCode, 200);
    const membership = claimResponse.json();
    assert.equal(membership.unitId, unitId);
    assert.equal(membership.type, "OWNER");
    assert.equal(membership.userEmail, "resident@agora.test");
    assert.equal(membership.validTo, null);

    const secondClaimResponse = await app.inject({
      method: "POST",
      url: "/invites/claim",
      headers: bearer(memberId),
      payload: { token: invite.claimToken },
    });
    assert.equal(secondClaimResponse.statusCode, 409);
    assert.equal(
      secondClaimResponse.json().detail,
      "You already hold an active membership for this unit.",
    );

    const revokeClaimedResponse = await app.inject({
      method: "DELETE",
      url: `/invites/${invite.id}`,
      headers: bearer(adminId),
    });
    assert.equal(revokeClaimedResponse.statusCode, 409);
    assert.equal(
      revokeClaimedResponse.json().detail,
      "A claimed invite cannot be revoked.",
    );
  });
});

test("claiming rejects malformed and unknown tokens", async () => {
  await withTestApp(async ({ app, memberId }) => {
    const headers = bearer(memberId);

    for (const token of ["short", "B".repeat(43)]) {
      const response = await app.inject({
        method: "POST",
        url: "/invites/claim",
        headers,
        payload: { token },
      });

      assert.equal(response.statusCode, 400, token);
      assert.equal(
        response.json().detail,
        "The request contains invalid input.",
      );
    }

    const patternValidButNotCanonical = "A".repeat(43);
    const canonicalResponse = await app.inject({
      method: "POST",
      url: "/invites/claim",
      headers,
      payload: { token: patternValidButNotCanonical },
    });
    assert.equal(canonicalResponse.statusCode, 400);
    assert.equal(canonicalResponse.json().detail, "The claim token is invalid.");

    const unknownToken = createInvitationTokenService().generate().token;
    const unknownResponse = await app.inject({
      method: "POST",
      url: "/invites/claim",
      headers,
      payload: { token: unknownToken },
    });
    assert.equal(unknownResponse.statusCode, 400);
    assert.equal(unknownResponse.json().detail, "The claim token is invalid.");
  });
});

test("administrators see memberships and strangers do not", async () => {
  await withTestApp(
    async ({ app, adminId, memberId, organizationId, unitId }) => {
      const created = await app.inject({
        method: "POST",
        url: `/organizations/${organizationId}/invites`,
        headers: bearer(adminId),
        payload: { email: "resident@agora.test", unitId, role: "OWNER" },
      });
      await app.inject({
        method: "POST",
        url: "/invites/claim",
        headers: bearer(memberId),
        payload: { token: created.json().claimToken },
      });

      const membershipsResponse = await app.inject({
        method: "GET",
        url: `/organizations/${organizationId}/memberships`,
        headers: bearer(adminId),
      });
      assert.equal(membershipsResponse.statusCode, 200);
      assert.equal(membershipsResponse.json().length, 1);
      assert.equal(membershipsResponse.json()[0].unitNumber, "3B");

      const strangerResponse = await app.inject({
        method: "GET",
        url: `/organizations/${organizationId}/memberships`,
        headers: bearer(randomUUID()),
      });
      assert.equal(strangerResponse.statusCode, 404);
    },
  );
});

test("OpenAPI documents the invitation surface", async () => {
  const invites = new MemoryInvitationsRepository();
  const organizations = new MemoryOrganizationsRepository();
  const invitations = createInvitationsService({
    repository: invites,
    organizations,
    tokens: createInvitationTokenService(),
  });
  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations,
    memberships: unusedMemberships,
    organizationRequests: unusedOrganizationRequests,
    database: { async ping(): Promise<void> {} },
    documentationEnabled: true,
    logger: false,
  });
  await app.ready();

  try {
    const schema = app.swagger();

    assert.equal("openapi" in schema, true);
    assert.ok(schema.paths?.["/organizations/{organizationId}/invites"]?.post);
    assert.ok(schema.paths?.["/organizations/{organizationId}/invites"]?.get);
    assert.ok(schema.paths?.["/invites/{inviteId}"]?.delete);
    assert.ok(schema.paths?.["/invites/claim"]?.post);
    assert.ok(
      schema.paths?.["/organizations/{organizationId}/memberships"]?.get,
    );
    assert.deepEqual(
      schema.paths?.["/invites/claim"]?.post?.security,
      [{ CoreAccessToken: [] }],
    );
    assert.ok(
      schema.paths?.["/organizations/{organizationId}/invites"]?.post
        ?.responses?.["409"],
    );
  } finally {
    await app.close();
  }
});
