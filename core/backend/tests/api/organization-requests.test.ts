import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app";
import type { AuthService } from "../../src/modules/auth/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import type { MembershipsService } from "../../src/modules/memberships/service";
import {
  PendingOrganizationRequestExistsError,
  type CreateOrganizationRequestInput,
  type OrganizationRequestRecord,
  type OrganizationRequestsRepository,
  type ReviewOrganizationRequestInput,
  type ReviewOrganizationRequestResult,
} from "../../src/modules/organization-requests/repository";
import { createOrganizationRequestsService } from "../../src/modules/organization-requests/service";
import type { OrganizationsService } from "../../src/modules/organizations/service";

const unusedOrganizations: OrganizationsService = {
  async listVisibleOrganizations() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
  async getVisibleOrganization() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
  async updateOrganization() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
  async createUnit() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
  async updateUnit() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
  async deleteUnit() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
  async deleteOrganization() {
    throw new Error("Organizations should not be used by organization-requests tests");
  },
};

const unusedInvitations: InvitationsService = {
  async createInvite() {
    throw new Error("Invitations should not be used by organization-requests tests");
  },
  async listInvites() {
    throw new Error("Invitations should not be used by organization-requests tests");
  },
  async revokeInvite() {
    throw new Error("Invitations should not be used by organization-requests tests");
  },
  async claimInvite() {
    throw new Error("Invitations should not be used by organization-requests tests");
  },
  async listMemberships() {
    throw new Error("Invitations should not be used by organization-requests tests");
  },
};

const unusedMemberships: MembershipsService = {
  async assignMembership() {
    throw new Error("Memberships should not be used by organization-requests tests");
  },
  async updateMembership() {
    throw new Error("Memberships should not be used by organization-requests tests");
  },
};

const unusedAuth: AuthService = {
  async updateCurrentUser() { throw new Error("Not used by this test"); },
  async register() {
    throw new Error("Auth should not be used by organization-requests tests");
  },
  async login() {
    throw new Error("Auth should not be used by organization-requests tests");
  },
  async refresh() {
    throw new Error("Auth should not be used by organization-requests tests");
  },
  async logout() {
    throw new Error("Auth should not be used by organization-requests tests");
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
      email: "organization-requests@example.com",
      organizations: [],
    };
  },
  async eraseAccount() {
    throw new Error("Auth should not be used by organization-requests tests");
  },
};

class MemoryOrganizationRequestsRepository
  implements OrganizationRequestsRepository
{
  readonly requests = new Map<string, OrganizationRequestRecord>();
  readonly approvedOrganizations = new Map<
    string,
    { id: string; name: string; adminUserId: string }
  >();

  seedRequest(request: OrganizationRequestRecord): void {
    this.requests.set(request.id, request);
  }

  async createRequest(
    input: CreateOrganizationRequestInput,
  ): Promise<OrganizationRequestRecord> {
    const duplicate = [...this.requests.values()].some(
      (request) =>
        request.requesterUserId === input.requesterUserId &&
        request.status === "PENDING",
    );

    if (duplicate) {
      throw new PendingOrganizationRequestExistsError();
    }

    const request: OrganizationRequestRecord = {
      id: input.id,
      requesterUserId: input.requesterUserId,
      organizationName: input.organizationName,
      address: input.address,
      status: "PENDING",
      reviewedByUserId: null,
      reviewedAt: null,
      rejectionReason: null,
      createdAt: input.createdAt,
      updatedAt: input.updatedAt,
    };
    this.requests.set(request.id, request);
    return request;
  }

  async listForRequester(requesterUserId: string): Promise<OrganizationRequestRecord[]> {
    return [...this.requests.values()].filter((request) => request.requesterUserId === requesterUserId);
  }

  async withdrawRequest(requesterUserId: string, requestId: string) {
    const request = this.requests.get(requestId);
    if (request?.requesterUserId !== requesterUserId) {
      return "not-found" as const;
    }
    if (request.status !== "PENDING") {
      return "already-reviewed" as const;
    }
    this.requests.delete(requestId);
    return "withdrawn" as const;
  }

  async findRequestById(requestId: string): Promise<OrganizationRequestRecord | null> {
    return this.requests.get(requestId) ?? null;
  }

  async listRequests(status: "PENDING" | "APPROVED" | "REJECTED") {
    return [...this.requests.values()]
      .filter((request) => request.status === status)
      .sort(
        (left, right) =>
          (left.createdAt?.getTime() ?? 0) - (right.createdAt?.getTime() ?? 0),
      );
  }

  async reviewRequest(
    requestId: string,
    input: ReviewOrganizationRequestInput,
  ): Promise<ReviewOrganizationRequestResult> {
    const request = this.requests.get(requestId);

    if (request === undefined) {
      return { kind: "not-found" as const };
    }
    if (request.status !== "PENDING") {
      return { kind: "already-reviewed" as const };
    }

    request.status = input.status;
    request.reviewedByUserId = input.reviewedByUserId;
    request.reviewedAt = input.reviewedAt;
    request.rejectionReason = input.rejectionReason;
    request.updatedAt = input.updatedAt;

    if (input.status === "APPROVED" && input.organizationId !== null) {
      this.approvedOrganizations.set(input.organizationId, {
        id: input.organizationId,
        name: request.organizationName,
        adminUserId: request.requesterUserId,
      });
    }

    return { kind: "reviewed" as const, request };
  }
}

interface TestContext {
  app: FastifyInstance;
  requesterId: string;
  strangerId: string;
  superUserId: string;
  requests: MemoryOrganizationRequestsRepository;
}

async function withTestApp(
  callback: (context: TestContext) => Promise<void>,
): Promise<void> {
  const requests = new MemoryOrganizationRequestsRepository();
  const requesterId = randomUUID();
  const strangerId = randomUUID();
  const superUserId = randomUUID();

  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: unusedMemberships,
    organizationRequests: createOrganizationRequestsService({
      repository: requests,
      superUserIds: new Set([superUserId]),
    }),
    database: { async ping(): Promise<void> {} },
    documentationEnabled: false,
    logger: false,
  });
  await app.ready();

  try {
    await callback({
      app,
      requesterId,
      strangerId,
      superUserId,
      requests,
    });
  } finally {
    await app.close();
  }
}

function bearer(userId: string): { authorization: string } {
  return { authorization: `Bearer ${userId}` };
}

test("organization-request endpoints require a bearer token", async () => {
  await withTestApp(async ({ app }) => {
    const requests = [
      {
        method: "POST",
        url: "/organizations/requests",
        payload: { name: "Atlas Tower" },
      },
      { method: "GET", url: "/organizations/requests/mine" },
      { method: "GET", url: "/organization-requests" },
      {
        method: "PATCH",
        url: `/organization-requests/${randomUUID()}`,
        payload: { status: "APPROVED" },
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

test("2.1-A: an authenticated user can request an organization", async () => {
  await withTestApp(async ({ app, requesterId }) => {
    const response = await app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers: bearer(requesterId),
      payload: { name: "  Atlas Tower  ", address: "  1 Main Street  " },
    });

    assert.equal(response.statusCode, 201);
    const created = response.json();
    assert.equal(created.organizationName, "Atlas Tower");
    assert.equal(created.address, "1 Main Street");
    assert.equal(created.status, "PENDING");
    assert.equal(created.requesterUserId, requesterId);
    assert.equal(created.reviewedByUserId, null);
    assert.equal(created.reviewedAt, null);
    assert.equal(created.rejectionReason, null);
    assert.equal(typeof created.createdAt, "string");
    assert.equal(typeof created.updatedAt, "string");
  });
});

test("only the requester can withdraw a pending request and submit again", async () => {
  await withTestApp(async ({ app, requesterId, strangerId, superUserId }) => {
    const submit = (name: string) => app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers: bearer(requesterId),
      payload: { name },
    });
    const first = await submit("Atlas Tower");
    assert.equal(first.statusCode, 201);
    const url = `/organizations/requests/${first.json().id}`;

    assert.equal((await app.inject({ method: "DELETE", url })).statusCode, 401);
    for (const actor of [strangerId, superUserId]) {
      const other = await app.inject({ method: "DELETE", url, headers: bearer(actor) });
      assert.equal(other.statusCode, 404);
    }
    assert.equal((await submit("Second Tower")).statusCode, 409);

    const withdrawn = await app.inject({ method: "DELETE", url, headers: bearer(requesterId) });
    assert.equal(withdrawn.statusCode, 204);
    assert.equal(withdrawn.body, "");
    assert.equal(
      (await app.inject({ method: "DELETE", url, headers: bearer(requesterId) })).statusCode,
      404,
    );
    const own = await app.inject({
      method: "GET",
      url: "/organizations/requests/mine",
      headers: bearer(requesterId),
    });
    assert.equal(own.statusCode, 200);
    assert.deepEqual(own.json(), { items: [], canRequestMore: true });

    const replacement = await submit("Second Tower");
    assert.equal(replacement.statusCode, 201);
    const replacementId = replacement.json().id;
    const rejected = await app.inject({
      method: "PATCH",
      url: `/organization-requests/${replacementId}`,
      headers: bearer(superUserId),
      payload: { status: "REJECTED", rejectionReason: "Address is incomplete." },
    });
    assert.equal(rejected.statusCode, 200);
    const withdrawReviewed = await app.inject({
      method: "DELETE",
      url: `/organizations/requests/${replacementId}`,
      headers: bearer(requesterId),
    });
    assert.equal(withdrawReviewed.statusCode, 409);
  });
});

test("requesters can read their own status and rejection reason after review", async () => {
  await withTestApp(async ({ app, requesterId, strangerId, superUserId }) => {
    const ownUrl = "/organizations/requests/mine";
    const submit = (userId: string, name: string) => app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers: bearer(userId),
      payload: { name },
    });
    const read = (userId: string) => app.inject({
      method: "GET",
      url: ownUrl,
      headers: bearer(userId),
    });

    assert.deepEqual((await read(requesterId)).json(), { items: [], canRequestMore: true });
    const submitted = await submit(requesterId, "Atlas Tower");
    assert.equal(submitted.statusCode, 201);
    const { id, createdAt } = submitted.json();
    const other = await submit(strangerId, "Other Tower");
    assert.equal(other.statusCode, 201);

    const item = {
      id,
      createdAt,
      organizationName: "Atlas Tower",
      address: null,
      status: "PENDING",
      rejectionReason: null,
    };
    const pending = await read(requesterId);
    assert.equal(pending.statusCode, 200);
    assert.equal(pending.headers["cache-control"], "private, no-store");
    assert.equal(pending.headers.vary, "Authorization");
    assert.deepEqual(pending.json(), { items: [item], canRequestMore: false });

    const rejected = await app.inject({
      method: "PATCH",
      url: `/organization-requests/${id}`,
      headers: bearer(superUserId),
      payload: { status: "REJECTED", rejectionReason: "Address is incomplete." },
    });
    assert.equal(rejected.statusCode, 200);
    assert.deepEqual((await read(requesterId)).json(), {
      items: [{ ...item, status: "REJECTED", rejectionReason: "Address is incomplete." }],
      canRequestMore: true,
    });
    assert.deepEqual((await read(superUserId)).json(), { items: [], canRequestMore: true });
    assert.deepEqual((await read(strangerId)).json().items.map((entry: { id: string }) => entry.id), [
      other.json().id,
    ]);
    const spoofed = await app.inject({
      method: "GET",
      url: `${ownUrl}?requesterUserId=${requesterId}`,
      headers: bearer(strangerId),
    });
    assert.equal(spoofed.statusCode, 400);
    assert.equal((await submit(requesterId, "Atlas Tower corrected")).statusCode, 201);
  });
});

test("request creation validates the body", async () => {
  await withTestApp(async ({ app, requesterId }) => {
    const headers = bearer(requesterId);

    for (const payload of [
      {},
      { name: "" },
      { name: "   " },
      { name: "A".repeat(256) },
      { name: "Atlas Tower", address: "A".repeat(256) },
      { name: "Atlas Tower", extra: "unexpected" },
      { address: "1 Main Street" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/organizations/requests",
        headers,
        payload,
      });

      assert.equal(response.statusCode, 400, JSON.stringify(payload));
      assert.equal(
        response.json().detail,
        "The request contains invalid input.",
      );
    }
  });
});

test("a second pending request from the same user conflicts", async () => {
  await withTestApp(async ({ app, requesterId }) => {
    const headers = bearer(requesterId);

    const firstResponse = await app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers,
      payload: { name: "Atlas Tower" },
    });
    assert.equal(firstResponse.statusCode, 201);

    const duplicateResponse = await app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers,
      payload: { name: "Another Tower" },
    });
    assert.equal(duplicateResponse.statusCode, 409);
    assert.equal(
      duplicateResponse.json().detail,
      "You already have a pending organization request.",
    );
  });
});

test("a request can be created again after the previous one was reviewed", async () => {
  await withTestApp(async ({ app, requesterId, superUserId }) => {
    const headers = bearer(requesterId);
    const created = await app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers,
      payload: { name: "Atlas Tower" },
    });
    const request = created.json();

    const reviewResponse = await app.inject({
      method: "PATCH",
      url: `/organization-requests/${request.id}`,
      headers: bearer(superUserId),
      payload: { status: "REJECTED", rejectionReason: "Duplicate request." },
    });
    assert.equal(reviewResponse.statusCode, 200);

    const retryResponse = await app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers,
      payload: { name: "Atlas Tower" },
    });
    assert.equal(retryResponse.statusCode, 201);
  });
});

test("listing requests requires a superuser", async () => {
  await withTestApp(
    async ({ app, requesterId, strangerId, superUserId }) => {
      await app.inject({
        method: "POST",
        url: "/organizations/requests",
        headers: bearer(requesterId),
        payload: { name: "Atlas Tower" },
      });

      const strangerResponse = await app.inject({
        method: "GET",
        url: "/organization-requests",
        headers: bearer(strangerId),
      });
      assert.equal(strangerResponse.statusCode, 403);
      assert.equal(
        strangerResponse.json().detail,
        "Superuser permissions are required.",
      );

      const superUserResponse = await app.inject({
        method: "GET",
        url: "/organization-requests",
        headers: bearer(superUserId),
      });
      assert.equal(superUserResponse.statusCode, 200);
      assert.equal(superUserResponse.json().length, 1);
      assert.equal(superUserResponse.json()[0].status, "PENDING");

      const approvedResponse = await app.inject({
        method: "GET",
        url: "/organization-requests?status=APPROVED",
        headers: bearer(superUserId),
      });
      assert.equal(approvedResponse.statusCode, 200);
      assert.deepEqual(approvedResponse.json(), []);
    },
  );
});

test("listing rejects an unknown status filter", async () => {
  await withTestApp(async ({ app, superUserId }) => {
    const response = await app.inject({
      method: "GET",
      url: "/organization-requests?status=ARCHIVED",
      headers: bearer(superUserId),
    });

    assert.equal(response.statusCode, 400);
    assert.equal(
      response.json().detail,
      "The request contains invalid input.",
    );
  });
});

test("approval creates the organization and its first administrator", async () => {
  await withTestApp(
    async ({ app, requesterId, superUserId, requests }) => {
      const created = await app.inject({
        method: "POST",
        url: "/organizations/requests",
        headers: bearer(requesterId),
        payload: { name: "Atlas Tower", address: "1 Main Street" },
      });
      const request = created.json();

      const response = await app.inject({
        method: "PATCH",
        url: `/organization-requests/${request.id}`,
        headers: bearer(superUserId),
        payload: { status: "APPROVED" },
      });

      assert.equal(response.statusCode, 200);
      const reviewed = response.json();
      assert.equal(reviewed.status, "APPROVED");
      assert.equal(reviewed.reviewedByUserId, superUserId);
      assert.equal(reviewed.rejectionReason, null);
      assert.equal(typeof reviewed.reviewedAt, "string");

      assert.equal(requests.approvedOrganizations.size, 1);
      const [organization] = requests.approvedOrganizations.values();
      assert.equal(organization.name, "Atlas Tower");
      assert.equal(organization.adminUserId, requesterId);
    },
  );
});

test("rejection requires a reason and echoes it", async () => {
  await withTestApp(async ({ app, requesterId, superUserId }) => {
    const created = await app.inject({
      method: "POST",
      url: "/organizations/requests",
      headers: bearer(requesterId),
      payload: { name: "Atlas Tower" },
    });
    const request = created.json();

    const missingReasonResponse = await app.inject({
      method: "PATCH",
      url: `/organization-requests/${request.id}`,
      headers: bearer(superUserId),
      payload: { status: "REJECTED" },
    });
    assert.equal(missingReasonResponse.statusCode, 400);
    assert.equal(
      missingReasonResponse.json().detail,
      "The request contains invalid input.",
    );

    const rejectedResponse = await app.inject({
      method: "PATCH",
      url: `/organization-requests/${request.id}`,
      headers: bearer(superUserId),
      payload: { status: "REJECTED", rejectionReason: "  Not enough info.  " },
    });
    assert.equal(rejectedResponse.statusCode, 200);
    assert.equal(rejectedResponse.json().status, "REJECTED");
    assert.equal(rejectedResponse.json().rejectionReason, "Not enough info.");

    const rejectedAgainResponse = await app.inject({
      method: "PATCH",
      url: `/organization-requests/${request.id}`,
      headers: bearer(superUserId),
      payload: { status: "APPROVED" },
    });
    assert.equal(rejectedAgainResponse.statusCode, 409);
    assert.equal(
      rejectedAgainResponse.json().detail,
      "The organization request has already been reviewed.",
    );
  });
});

test("reviewing is limited to superusers and existing requests", async () => {
  await withTestApp(
    async ({ app, requesterId, strangerId, superUserId }) => {
      const created = await app.inject({
        method: "POST",
        url: "/organizations/requests",
        headers: bearer(requesterId),
        payload: { name: "Atlas Tower" },
      });
      const request = created.json();

      const strangerResponse = await app.inject({
        method: "PATCH",
        url: `/organization-requests/${request.id}`,
        headers: bearer(strangerId),
        payload: { status: "APPROVED" },
      });
      assert.equal(strangerResponse.statusCode, 403);

      const missingResponse = await app.inject({
        method: "PATCH",
        url: `/organization-requests/${randomUUID()}`,
        headers: bearer(superUserId),
        payload: { status: "APPROVED" },
      });
      assert.equal(missingResponse.statusCode, 404);
      assert.equal(
        missingResponse.json().detail,
        "The organization request was not found.",
      );

      const malformedIdResponse = await app.inject({
        method: "PATCH",
        url: "/organization-requests/not-a-uuid",
        headers: bearer(superUserId),
        payload: { status: "APPROVED" },
      });
      assert.equal(malformedIdResponse.statusCode, 400);

      const invalidStatusResponse = await app.inject({
        method: "PATCH",
        url: `/organization-requests/${request.id}`,
        headers: bearer(superUserId),
        payload: { status: "PENDING" },
      });
      assert.equal(invalidStatusResponse.statusCode, 400);
    },
  );
});

test("OpenAPI documents the organization-request surface", async () => {
  const requests = new MemoryOrganizationRequestsRepository();
  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: unusedMemberships,
    organizationRequests: createOrganizationRequestsService({
      repository: requests,
      superUserIds: new Set([randomUUID()]),
    }),
    database: { async ping(): Promise<void> {} },
    documentationEnabled: true,
    logger: false,
  });
  await app.ready();

  try {
    const schema = app.swagger();

    assert.equal("openapi" in schema, true);
    const createPath = schema.paths?.["/organizations/requests"]?.post;
    const listPath = schema.paths?.["/organization-requests"]?.get;
    const reviewPath =
      schema.paths?.["/organization-requests/{requestId}"]?.patch;
    assert.ok(createPath);
    assert.ok(listPath);
    assert.ok(reviewPath);
    assert.deepEqual(createPath?.security, [{ CoreAccessToken: [] }]);
    assert.ok(createPath?.responses?.["201"]);
    assert.ok(createPath?.responses?.["409"]);
    assert.ok(reviewPath?.responses?.["404"]);
    assert.ok(reviewPath?.responses?.["409"]);
  } finally {
    await app.close();
  }
});
