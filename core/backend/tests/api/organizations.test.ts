import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app";
import {
  createAccessTokenService,
} from "../../src/modules/auth/access-token";
import type { AuthService } from "../../src/modules/auth/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import type { MembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";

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

interface StoredUnit extends Omit<UnitSummary, "organizationId"> {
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

  seedUnit(id: string, organizationId: string, number: string, name: string | null): void {
    this.units.set(id, { id, organizationId, number, name });
  }

  private isActiveMember(organization: StoredOrganization, userId: string): boolean {
    const validTo = organization.memberships.get(userId);
    return (
      validTo === null ||
      (validTo !== undefined && validTo.getTime() > Date.now())
    );
  }

  private toSummary(unit: StoredUnit): UnitSummary {
    return {
      id: unit.id,
      organizationId: unit.organizationId,
      name: unit.name,
      number: unit.number,
    };
  }

  listVisibleOrganizations(userId: string): Promise<OrganizationSummary[]> {
    const visible = [...this.organizations.values()].filter(
      (organization) =>
        organization.adminUserIds.includes(userId) ||
        this.isActiveMember(organization, userId),
    );
    return Promise.resolve(
      visible
        .sort((left, right) =>
          (left.name ?? "\uffff").localeCompare(right.name ?? "\uffff"),
        )
        .map(({ name, address, id }) => ({ id, name, address })),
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

    if (
      organization === undefined ||
      !organization.adminUserIds.includes(userId)
    ) {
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
      .sort((left, right) =>
        (left.number ?? "\uffff").localeCompare(right.number ?? "\uffff"),
      );
    return Promise.resolve(units.map((unit) => this.toSummary(unit)));
  }

  async findUnit(unitId: string) {
    const unit = this.units.get(unitId);
    return unit === undefined ? null : this.toSummary(unit);
  }

  async createUnit(_actorUserId: string, input: CreateUnitInput) {
    const duplicate = [...this.units.values()].some(
      (unit) =>
        unit.organizationId === input.organizationId &&
        unit.number === input.number,
    );

    if (duplicate) {
      throw new UnitNumberExistsError();
    }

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
      const duplicate = [...this.units.values()].some(
        (candidate) =>
          candidate.organizationId === unit.organizationId &&
          candidate.number === input.number &&
          candidate.id !== unit.id,
      );

      if (duplicate) {
throw new UnitNumberExistsError();
      }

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

    for (const unit of [...this.units.values()]) {
      if (unit.organizationId === organizationId) {
        this.units.delete(unit.id);
      }
    }

    return this.organizations.delete(organizationId) ? "deleted" : "not-found";
  }
}

const unusedInvitations: InvitationsService = {
  async createInvite() {
    throw new Error("Invitations should not be used by organizations tests");
  },
  async listInvites() {
    throw new Error("Invitations should not be used by organizations tests");
  },
  async revokeInvite() {
    throw new Error("Invitations should not be used by organizations tests");
  },
  async claimInvite() {
    throw new Error("Invitations should not be used by organizations tests");
  },
  async listMemberships() {
    throw new Error("Invitations should not be used by organizations tests");
  },
};

const unusedOrganizationRequests: OrganizationRequestsService = {
  async createRequest() {
    throw new Error("OrganizationRequests should not be used by organizations tests");
  },
  async listOwnRequests() {
    throw new Error("Requester history should not be used by this test");
  },
  async withdrawOwnRequest() {
    throw new Error("Requester history should not be used by this test");
  },
  async listRequests() {
    throw new Error("OrganizationRequests should not be used by organizations tests");
  },
  async reviewRequest() {
    throw new Error("OrganizationRequests should not be used by organizations tests");
  },
};

const unusedMemberships: MembershipsService = {
  async assignMembership() {
    throw new Error("Memberships should not be used by organizations tests");
  },
  async updateMembership() {
    throw new Error("Memberships should not be used by organizations tests");
  },
};

const unusedAuth: AuthService = {
  async updateCurrentUser() { throw new Error("Not used by this test"); },
  async register() {
    throw new Error("Auth should not be used by organizations tests");
  },
  async login() {
    throw new Error("Auth should not be used by organizations tests");
  },
  async refresh() {
    throw new Error("Auth should not be used by organizations tests");
  },
  async logout() {
    throw new Error("Auth should not be used by organizations tests");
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
      email: "organizations@example.com",
      organizations: [],
    };
  },
  async eraseAccount() {
    throw new Error("Auth should not be used by organizations tests");
  },
};

async function withTestApp(
  callback: (context: { app: FastifyInstance; repository: MemoryOrganizationsRepository }) => Promise<void>,
  documentationEnabled = false,
): Promise<void> {
  const repository = new MemoryOrganizationsRepository();
  const organizations = createOrganizationsService({ repository });
  const app = buildApp({
    auth: unusedAuth,
    organizations,
    invitations: unusedInvitations,
    memberships: unusedMemberships,
    organizationRequests: unusedOrganizationRequests,
    database: { async ping(): Promise<void> {} },
    documentationEnabled,
    logger: false,
  });
  await app.ready();

  try {
    await callback({ app, repository });
  } finally {
    await app.close();
  }
}

test("organization endpoints require a bearer token", async () => {
  await withTestApp(async ({ app }) => {
    const requests = [
      { method: "GET", url: "/organizations" },
      { method: "GET", url: `/organizations/${randomUUID()}` },
      { method: "PATCH", url: `/organizations/${randomUUID()}`, payload: { name: "X" } },
      { method: "POST", url: `/organizations/${randomUUID()}/units`, payload: { number: "1A" } },
      { method: "PATCH", url: `/units/${randomUUID()}`, payload: { number: "1A" } },
      { method: "DELETE", url: `/units/${randomUUID()}` },
      { method: "DELETE", url: `/organizations/${randomUUID()}` },
    ];

    for (const request of requests) {
      const response = await app.inject({
        method: request.method as "GET",
        url: request.url,
        payload: request.payload,
      });

      assert.equal(response.statusCode, 401, request.url);
      assert.equal(response.json().detail, "Not authenticated.");
      assert.equal(
        response.headers["www-authenticate"],
        'Bearer realm="agora-core"',
      );
    }
  });
});

test("an admin can manage their organization and units", async () => {
  await withTestApp(async ({ app, repository }) => {
    const adminId = randomUUID();
    const organizationId = randomUUID();
    repository.seedOrganization(organizationId, "Atlas Tower", [adminId]);

    const detailResponse = await app.inject({
      method: "GET",
      url: `/organizations/${organizationId}`,
      headers: { authorization: `Bearer ${adminId}` },
    });
    assert.equal(detailResponse.statusCode, 200);
    assert.deepEqual(detailResponse.json(), {
      id: organizationId,
      name: "Atlas Tower",
      address: null,
      units: [],
    });

    const createUnitResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/units`,
      headers: { authorization: `Bearer ${adminId}` },
      payload: { number: " 3B ", name: "Blue" },
    });
    assert.equal(createUnitResponse.statusCode, 201);
    const unit = createUnitResponse.json();
    assert.equal(unit.number, "3B");
    assert.equal(unit.name, "Blue");
    assert.equal("organizationId" in unit, false);

    const updateUnitResponse = await app.inject({
      method: "PATCH",
      url: `/units/${unit.id}`,
      headers: { authorization: `Bearer ${adminId}` },
      payload: { name: "Atrium" },
    });
    assert.equal(updateUnitResponse.statusCode, 200);
    assert.equal(updateUnitResponse.json().name, "Atrium");
    assert.equal(updateUnitResponse.json().number, "3B");

    const updateOrganizationResponse = await app.inject({
      method: "PATCH",
      url: `/organizations/${organizationId}`,
      headers: { authorization: `Bearer ${adminId}` },
      payload: { address: "1 Riverside Way" },
    });
    assert.equal(updateOrganizationResponse.statusCode, 200);
    assert.deepEqual(updateOrganizationResponse.json(), {
      id: organizationId,
      name: "Atlas Tower",
      address: "1 Riverside Way",
    });

    const detailAfterResponse = await app.inject({
      method: "GET",
      url: `/organizations/${organizationId}`,
      headers: { authorization: `Bearer ${adminId}` },
    });
    assert.equal(detailAfterResponse.json().units.length, 1);

    const deleteResponse = await app.inject({
      method: "DELETE",
      url: `/units/${unit.id}`,
      headers: { authorization: `Bearer ${adminId}` },
    });
    assert.equal(deleteResponse.statusCode, 204);
  });
});

test("members see the directory but cannot administer it", async () => {
  await withTestApp(async ({ app, repository }) => {
    const memberId = randomUUID();
    const organizationId = randomUUID();
    const organization = repository.seedOrganization(organizationId, "Atlas Tower");
    organization.memberships.set(memberId, null);
    const unitId = randomUUID();
    repository.seedUnit(unitId, organizationId, "3B", null);

    const detailResponse = await app.inject({
      method: "GET",
      url: `/organizations/${organizationId}`,
      headers: { authorization: `Bearer ${memberId}` },
    });
    assert.equal(detailResponse.statusCode, 200);
    assert.deepEqual(detailResponse.json().units, [
      { id: unitId, name: null, number: "3B" },
    ]);

    for (const mutation of [
      {
        method: "PATCH",
        url: `/organizations/${organizationId}`,
        payload: { name: "X" },
      },
      {
        method: "POST",
        url: `/organizations/${organizationId}/units`,
        payload: { number: "1A" },
      },
    ]) {
      const response = await app.inject({
        method: mutation.method as "PATCH",
        url: mutation.url,
        headers: { authorization: `Bearer ${memberId}` },
        payload: mutation.payload,
      });
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().detail, "The organization was not found.");
    }

    const unitResponse = await app.inject({
      method: "PATCH",
      url: `/units/${unitId}`,
      headers: { authorization: `Bearer ${memberId}` },
      payload: { name: "X" },
    });
    assert.equal(unitResponse.statusCode, 404);
    assert.equal(unitResponse.json().detail, "The organization was not found.");
  });
});

test("2.8-A: strangers cannot see or modify organizations and units", async () => {
  await withTestApp(async ({ app, repository }) => {
    const organizationId = randomUUID();
    const unitId = randomUUID();
    repository.seedOrganization(organizationId, "Atlas Tower", [randomUUID()]);
    repository.seedUnit(unitId, organizationId, "3B", null);

    const detailResponse = await app.inject({
      method: "GET",
      url: `/organizations/${organizationId}`,
      headers: { authorization: `Bearer ${randomUUID()}` },
    });
    assert.equal(detailResponse.statusCode, 404);

    const deleteResponse = await app.inject({
      method: "DELETE",
      url: `/units/${unitId}`,
      headers: { authorization: `Bearer ${randomUUID()}` },
    });
    assert.equal(deleteResponse.statusCode, 404);
    assert.equal(
      deleteResponse.json().detail,
      "The organization was not found.",
    );

    const listResponse = await app.inject({
      method: "GET",
      url: "/organizations",
      headers: { authorization: `Bearer ${randomUUID()}` },
    });
    assert.deepEqual(listResponse.json(), []);
  });
});

test("invalid bodies and identifiers are rejected with 400", async () => {
  await withTestApp(async ({ app, repository }) => {
    const adminId = randomUUID();
    const organizationId = randomUUID();
    repository.seedOrganization(organizationId, "Atlas Tower", [adminId]);
    const unitId = randomUUID();
    repository.seedUnit(unitId, organizationId, "3B", null);
    const headers = { authorization: `Bearer ${adminId}` };

    for (const request of [
      { method: "PATCH", url: `/organizations/${organizationId}`, payload: {} },
      { method: "PATCH", url: `/organizations/${organizationId}`, payload: { name: " " } },
      { method: "POST", url: `/organizations/${organizationId}/units`, payload: {} },
      { method: "POST", url: `/organizations/${organizationId}/units`, payload: { number: "" } },
      { method: "PATCH", url: `/units/${unitId}`, payload: {} },
      { method: "GET", url: "/organizations/not-a-uuid" },
      { method: "PATCH", url: `/organizations/${randomUUID()}`, payload: { name: "x", unknown: "y" } },
    ]) {
      const response = await app.inject({
        method: request.method as "PATCH",
        url: request.url,
        headers,
        payload: request.payload,
      });

      assert.equal(response.statusCode, 400, JSON.stringify(request));
      assert.equal(response.json().detail, "The request contains invalid input.");
    }
  });
});

test("duplicate unit numbers conflict and referenced units cannot be deleted", async () => {
  await withTestApp(async ({ app, repository }) => {
    const adminId = randomUUID();
    const organizationId = randomUUID();
    repository.seedOrganization(organizationId, "Atlas Tower", [adminId]);
    const unitId = randomUUID();
    repository.seedUnit(unitId, organizationId, "3B", null);
    repository.referencedUnitIds.add(unitId);
    const headers = { authorization: `Bearer ${adminId}` };

    const duplicateResponse = await app.inject({
      method: "POST",
      url: `/organizations/${organizationId}/units`,
      headers,
      payload: { number: "3B" },
    });
    assert.equal(duplicateResponse.statusCode, 409);
    assert.equal(
      duplicateResponse.json().detail,
      "A unit with this number already exists in the organization.",
    );

    const referencedResponse = await app.inject({
      method: "DELETE",
      url: `/units/${unitId}`,
      headers,
    });
    assert.equal(referencedResponse.statusCode, 409);
    assert.equal(
      referencedResponse.json().detail,
      "The unit cannot be deleted because it is referenced by memberships or invites.",
    );
  });
});

test("2.10-A: only an admin can delete an organization, and a blocked one answers 409", async () => {
  await withTestApp(async ({ app, repository }) => {
    const adminId = randomUUID();
    const memberId = randomUUID();
    const strangerId = randomUUID();
    const organizationId = randomUUID();
    const organization = repository.seedOrganization(organizationId, "Atlas Tower", [
      adminId,
    ]);
    organization.memberships.set(memberId, null);
    const unitId = randomUUID();
    repository.seedUnit(unitId, organizationId, "3B", null);
    const otherId = randomUUID();
    repository.seedOrganization(otherId, "Beta Court", [adminId]);

    const remove = (userId: string, id: string) =>
      app.inject({
        method: "DELETE",
        url: `/organizations/${id}`,
        headers: { authorization: `Bearer ${userId}` },
      });

    for (const userId of [memberId, strangerId]) {
      const refused = await remove(userId, organizationId);
      assert.equal(refused.statusCode, 404);
      assert.equal(refused.json().detail, "The organization was not found.");
    }
    assert.equal(repository.organizations.has(organizationId), true);

    const invalid = await remove(adminId, "not-a-uuid");
    assert.equal(invalid.statusCode, 400);

    repository.blockedOrganizationIds.add(organizationId);
    const blocked = await remove(adminId, organizationId);
    assert.equal(blocked.statusCode, 409);
    assert.equal(
      blocked.json().detail,
      "The organization cannot be deleted because a motion went past draft, or it has memberships, proposals or clauses.",
    );
    assert.equal(repository.organizations.has(organizationId), true);
    assert.equal(repository.units.has(unitId), true);

    repository.blockedOrganizationIds.delete(organizationId);
    const deleted = await remove(adminId, organizationId);
    assert.equal(deleted.statusCode, 204);
    assert.equal(repository.organizations.has(organizationId), false);
    assert.equal(repository.units.has(unitId), false);
    assert.equal(repository.organizations.has(otherId), true);

    const again = await remove(adminId, organizationId);
    assert.equal(again.statusCode, 404);
  });
});

test("OpenAPI documents the organization surface and bearer protection", async () => {
  await withTestApp(
    async ({ app }) => {
      const schema = app.swagger();

      assert.equal("openapi" in schema, true);
      assert.ok(schema.paths?.["/organizations"]?.get);
      assert.ok(schema.paths?.["/organizations/{organizationId}"]?.get);
      assert.ok(schema.paths?.["/organizations/{organizationId}"]?.patch);
      assert.ok(schema.paths?.["/organizations/{organizationId}"]?.delete);
      assert.ok(schema.paths?.["/organizations/{organizationId}/units"]?.post);
      assert.ok(schema.paths?.["/units/{unitId}"]?.patch);
      assert.ok(schema.paths?.["/units/{unitId}"]?.delete);
      assert.deepEqual(schema.paths?.["/organizations"]?.get?.security, [
        { CoreAccessToken: [] },
      ]);
      assert.deepEqual(
        schema.paths?.["/organizations/{organizationId}/units"]?.post?.security,
        [{ CoreAccessToken: [] }],
      );
      assert.ok(
        schema.paths?.["/organizations/{organizationId}/units"]?.post?.responses?.[
          "409"
        ],
      );
    },
    true,
  );
});
