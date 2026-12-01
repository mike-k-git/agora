import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";

import type { FastifyInstance } from "fastify";

import { buildApp } from "../../src/app";
import type { DatabaseHealthClient } from "../../src/database/prisma";
import type { AuthService } from "../../src/modules/auth/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import type { MembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";

import type { OrganizationsService } from "../../src/modules/organizations/service";

const unusedOrganizationRequests: OrganizationRequestsService = {
  async createRequest() {
    throw new Error("OrganizationRequests should not be used by health tests");
  },
  async listOwnRequests() {
    throw new Error("Requester history should not be used by this test");
  },
  async withdrawOwnRequest() {
    throw new Error("Requester history should not be used by this test");
  },
  async listRequests() {
    throw new Error("OrganizationRequests should not be used by health tests");
  },
  async reviewRequest() {
    throw new Error("OrganizationRequests should not be used by health tests");
  },
};

const unusedMemberships: MembershipsService = {
  async assignMembership() {
    throw new Error("Memberships should not be used by health tests");
  },
  async updateMembership() {
    throw new Error("Memberships should not be used by health tests");
  },
};

const unusedInvitations: InvitationsService = {
  async createInvite() {
    throw new Error("Invitations should not be used by health tests");
  },
  async listInvites() {
    throw new Error("Invitations should not be used by health tests");
  },
  async revokeInvite() {
    throw new Error("Invitations should not be used by health tests");
  },
  async claimInvite() {
    throw new Error("Invitations should not be used by health tests");
  },
  async listMemberships() {
    throw new Error("Invitations should not be used by health tests");
  },
};

const unusedAuth: AuthService = {
  async updateCurrentUser() { throw new Error("Not used by this test"); },
  async register() {
    throw new Error("Auth should not be used by health tests");
  },
  async login() {
    throw new Error("Auth should not be used by health tests");
  },
  async refresh() {
    throw new Error("Auth should not be used by health tests");
  },
  async logout() {
    throw new Error("Auth should not be used by health tests");
  },
  async eraseAccount() {
    throw new Error("Auth should not be used by health tests");
  },
  async verifyAccessToken() {
    throw new Error("Auth should not be used by health tests");
  },
  async getCurrentUser(userId) {
    return {
      id: userId,
      name: null,
      firstName: null,
      lastName: null,
      email: "health@example.com",
      organizations: [],
    };
  },
};

const unusedOrganizations: OrganizationsService = {
  async listVisibleOrganizations() {
    throw new Error("Organizations should not be used by health tests");
  },
  async getVisibleOrganization() {
    throw new Error("Organizations should not be used by health tests");
  },
  async updateOrganization() {
    throw new Error("Organizations should not be used by health tests");
  },
  async createUnit() {
    throw new Error("Organizations should not be used by health tests");
  },
  async updateUnit() {
    throw new Error("Organizations should not be used by health tests");
  },
  async deleteUnit() {
    throw new Error("Organizations should not be used by health tests");
  },
  async deleteOrganization() {
    throw new Error("Organizations should not be used by health tests");
  },
};

async function withTestApp(
  database: DatabaseHealthClient,
  callback: (app: FastifyInstance) => Promise<void>,
  documentationEnabled = false,
): Promise<void> {
  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: unusedMemberships,
    organizationRequests: unusedOrganizationRequests,
    database,
    documentationEnabled,
    logger: false,
  });
  await app.ready();

  try {
    await callback(app);
  } finally {
    await app.close();
  }
}

test("GET /health reports liveness without accessing PostgreSQL", async () => {
  let pingCount = 0;

  await withTestApp(
    {
      async ping(): Promise<void> {
        pingCount += 1;
      },
    },
    async (app) => {
      const response = await app.inject({ method: "GET", url: "/health" });
      const body = response.json<{
        service: string;
        status: string;
        timestamp: string;
      }>();

      assert.equal(response.statusCode, 200);
      assert.equal(pingCount, 0);
      assert.deepEqual(
        {
          ...body,
          timestamp: "<timestamp>",
        },
        {
          status: "ok",
          service: "agora-core-backend",
          timestamp: "<timestamp>",
        },
      );
      assert.equal(Number.isNaN(Date.parse(body.timestamp)), false);
    },
  );
});

test("GET /ready reports PostgreSQL readiness", async () => {
  let pingCount = 0;

  await withTestApp(
    {
      async ping(): Promise<void> {
        pingCount += 1;
      },
    },
    async (app) => {
      const response = await app.inject({ method: "GET", url: "/ready" });
      const body = response.json<{
        database: string;
        service: string;
        status: string;
        timestamp: string;
      }>();

      assert.equal(response.statusCode, 200);
      assert.equal(pingCount, 1);
      assert.deepEqual(
        {
          ...body,
          timestamp: "<timestamp>",
        },
        {
          status: "ready",
          service: "agora-core-backend",
          timestamp: "<timestamp>",
          database: "connected",
        },
      );
    },
  );
});

test("GET /ready returns a sanitized 503 when PostgreSQL is unavailable", async () => {
  await withTestApp(
    {
      async ping(): Promise<void> {
        throw new Error("postgresql://user:secret@database/internal");
      },
    },
    async (app) => {
      const response = await app.inject({ method: "GET", url: "/ready" });

      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.json(), {
        detail: "The database is unavailable.",
      });
      assert.equal(response.body.includes("secret"), false);
      assert.equal(typeof response.headers["x-request-id"], "string");
    },
  );
});

test("database failures do not expose credentials in logs", async () => {
  const logChunks: string[] = [];
  const logStream = new Writable({
    write(chunk, _encoding, callback): void {
      logChunks.push(String(chunk));
      callback();
    },
  });
  const app = buildApp({
    auth: unusedAuth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: unusedMemberships,
    organizationRequests: unusedOrganizationRequests,
    database: {
      async ping(): Promise<void> {
        throw new Error("postgresql://user:secret@database/internal");
      },
    },
    documentationEnabled: false,
    logger: { level: "error", stream: logStream },
  });
  await app.ready();

  try {
    const response = await app.inject({ method: "GET", url: "/ready" });

    assert.equal(response.statusCode, 503);
  } finally {
    await app.close();
  }

  const logs = logChunks.join("");
  assert.equal(logs.includes("secret"), false);
  assert.match(logs, /"errorType":"Error"/u);
  assert.match(logs, /The database is unavailable\./u);
});

test("responses preserve valid request IDs and replace invalid ones", async () => {
  await withTestApp(
    { async ping(): Promise<void> {} },
    async (app) => {
      const validResponse = await app.inject({
        method: "GET",
        url: "/health",
        headers: { "x-request-id": "core-health-123" },
      });
      const invalidResponse = await app.inject({
        method: "GET",
        url: "/health",
        headers: { "x-request-id": "invalid request id" },
      });

      assert.equal(
        validResponse.headers["x-request-id"],
        "core-health-123",
      );
      assert.match(
        String(invalidResponse.headers["x-request-id"]),
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      );
    },
  );
});

test("unknown routes use the RFC detail error contract", async () => {
  await withTestApp(
    { async ping(): Promise<void> {} },
    async (app) => {
      const response = await app.inject({ method: "GET", url: "/missing" });

      assert.equal(response.statusCode, 404);
      assert.deepEqual(response.json(), {
        detail: "The requested route does not exist.",
      });
      assert.equal(typeof response.headers["x-request-id"], "string");
    },
  );
});

test("OpenAPI documentation is absent when disabled", async () => {
  await withTestApp(
    { async ping(): Promise<void> {} },
    async (app) => {
      const response = await app.inject({
        method: "GET",
        url: "/documentation/json",
      });

      assert.equal(response.statusCode, 404);
      assert.deepEqual(response.json(), {
        detail: "The requested route does not exist.",
      });
    },
  );
});

test("OpenAPI includes the liveness and readiness endpoints", async () => {
  await withTestApp(
    { async ping(): Promise<void> {} },
    async (app) => {
      const schema = app.swagger();

      assert.ok(schema.paths?.["/health"]);
      assert.ok(schema.paths?.["/ready"]);

      if (!("openapi" in schema)) {
        assert.fail("Expected an OpenAPI 3 document");
      }

      assert.deepEqual(schema.servers, [
        { url: "/api/core", description: "Core API through Nginx" },
      ]);
    },
    true,
  );
});

test("Swagger UI uses relative assets behind the Nginx path prefix", async () => {
  await withTestApp(
    { async ping(): Promise<void> {} },
    async (app) => {
      const response = await app.inject({
        method: "GET",
        url: "/documentation/",
      });

      assert.equal(response.statusCode, 200);
      assert.match(
        response.body,
        /href="\.\/static\/swagger-ui\.css"/u,
      );

      const noTrailingSlashResponse = await app.inject({
        method: "GET",
        url: "/documentation",
      });
      assert.equal(noTrailingSlashResponse.statusCode, 200);
      assert.match(
        noTrailingSlashResponse.body,
        /href="\/api\/core\/documentation\/static\/swagger-ui\.css"/u,
      );
    },
    true,
  );
});
