import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { buildApp } from "../../src/app";
import { createDatabaseClient } from "../../src/database/prisma";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createPasswordService } from "../../src/modules/auth/password";
import { createRefreshCredentialService } from "../../src/modules/auth/refresh-credential";
import { createAuthRepository } from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import type { MembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";
import { createOrganizationsRepository } from "../../src/modules/organizations/repository";
import { createOrganizationsService } from "../../src/modules/organizations/service";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !decodeURIComponent(new URL(databaseUrl).pathname.slice(1)).endsWith("_test")) {
  throw new Error("TEST_DATABASE_URL must name a database ending in _test");
}
async function setup(createId?: () => string) {
  const database = createDatabaseClient(databaseUrl!);
  let userId: string = randomUUID();
  const organizationId = randomUUID(), otherOrganizationId = randomUUID();
  const email = `${userId}@example.test`, password = "synthetic-unit-password";
  const passwords = await createPasswordService();
  const auth = createAuthService({ repository: createAuthRepository(database.prisma), passwords,
    accessTokens: createAccessTokenService(Buffer.alloc(32, 19)), refreshCredentials: createRefreshCredentialService() });
  const organizations = createOrganizationsService({ repository: createOrganizationsRepository(database.prisma), createId });
  const app = buildApp({ auth, database, organizations, logger: false,
    invitations: {} as InvitationsService, memberships: {} as MembershipsService, organizationRequests: {} as OrganizationRequestsService });
  async function cleanup() {
    await app.close();
    try {
      await database.prisma.unit.deleteMany({ where: { organizationId: { in: [organizationId, otherOrganizationId] } } });
      await database.prisma.organizationAdmin.deleteMany({ where: { userId } });
      await database.prisma.organization.deleteMany({ where: { id: { in: [organizationId, otherOrganizationId] } } });
      await database.prisma.refreshToken.deleteMany({ where: { userId } });
      await database.prisma.user.deleteMany({ where: { id: userId } });
    } finally { await database.disconnect(); }
  }
  try {
    const registered = await auth.register(email, password);
    // Use the registered account's real ID; never fabricate authentication or
    // replace the repository/adapter being exercised by these HTTP checks.
    userId = registered.id;
    for (const id of [organizationId, otherOrganizationId]) {
      await database.prisma.organization.create({ data: { id, name: "Synthetic unit conflict test" } });
      await database.prisma.organizationAdmin.create({ data: { id: randomUUID(), organizationId: id, userId } });
    }
    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email, password } });
    assert.equal(login.statusCode, 200);
    const headers = { authorization: `Bearer ${login.json().accessToken}` };
    return { database, organizationId, otherOrganizationId, cleanup,
      create: (number: string, org = organizationId) => app.inject({ method: "POST", url: `/organizations/${org}/units`, headers, payload: { number } }),
      update: (id: string, number: string) => app.inject({ method: "PATCH", url: `/units/${id}`, headers, payload: { number } }),
    };
  } catch (error) { await cleanup(); throw error; }
}
type Fixture = Awaited<ReturnType<typeof setup>>;
async function fixture(run: (f: Fixture) => Promise<void>, createId?: () => string) {
  const f = await setup(createId); try { await run(f); } finally { await f.cleanup(); }
}
const conflict = { detail: "A unit with this number already exists in the organization." };

test("unit HTTP duplicate create returns 409 through the real Prisma adapter without a partial write", async () => {
  await fixture(async (f) => {
    const first = await f.create("1A"); assert.equal(first.statusCode, 201);
    const before = await f.database.prisma.unit.findUniqueOrThrow({ where: { id: first.json().id } });
    const duplicate = await f.create("1A"); assert.equal(duplicate.statusCode, 409); assert.deepEqual(duplicate.json(), conflict);
    assert.deepEqual(await f.database.prisma.unit.findUniqueOrThrow({ where: { id: before.id } }), before);
    assert.equal(await f.database.prisma.unit.count({ where: { organizationId: f.organizationId } }), 1);
  });
});

test("unit HTTP duplicate rename returns 409 and rolls back the full existing row", async () => {
  await fixture(async (f) => {
    assert.equal((await f.create("1A")).statusCode, 201);
    const second = await f.create("2A"); assert.equal(second.statusCode, 201);
    const before = await f.database.prisma.unit.findUniqueOrThrow({ where: { id: second.json().id } });
    const duplicate = await f.update(before.id, "1A"); assert.equal(duplicate.statusCode, 409); assert.deepEqual(duplicate.json(), conflict);
    assert.deepEqual(await f.database.prisma.unit.findUniqueOrThrow({ where: { id: before.id } }), before);
  });
});

test("unit HTTP permits equal numbers across organizations and self-renaming", async () => {
  await fixture(async (f) => {
    const first = await f.create("1A"); assert.equal(first.statusCode, 201);
    assert.equal((await f.create("1A", f.otherOrganizationId)).statusCode, 201);
    assert.equal((await f.update(first.json().id, "1A")).statusCode, 200);
  });
});

test("unit HTTP concurrent creates yield one 201 and one 409, not a server error", async () => {
  await fixture(async (f) => {
    const responses = await Promise.all([f.create("1A"), f.create("1A")]);
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [201, 409]);
    assert.deepEqual(responses.find((r) => r.statusCode === 409)!.json(), conflict);
    assert.equal(await f.database.prisma.unit.count({ where: { organizationId: f.organizationId, number: "1A" } }), 1);
  });
});

test("unit HTTP concurrent renames yield one success and one unchanged conflicting row", async () => {
  await fixture(async (f) => {
    const first = await f.create("1A"), second = await f.create("2A");
    assert.equal(first.statusCode, 201); assert.equal(second.statusCode, 201);
    const ids = [first.json().id, second.json().id] as string[];
    const before = await Promise.all(ids.map((id) => f.database.prisma.unit.findUniqueOrThrow({ where: { id } })));
    const responses = await Promise.all(ids.map((id) => f.update(id, "3A")));
    assert.deepEqual(responses.map((r) => r.statusCode).sort(), [200, 409]);
    const losing = responses.findIndex((r) => r.statusCode === 409);
    assert.deepEqual(await f.database.prisma.unit.findUniqueOrThrow({ where: { id: ids[losing] } }), before[losing]);
    assert.equal(await f.database.prisma.unit.count({ where: { organizationId: f.organizationId, number: "3A" } }), 1);
  });
});

test("unit HTTP unrelated primary-key failure remains a sanitized 500, never a number conflict", async () => {
  const id = randomUUID();
  await fixture(async (f) => {
    assert.equal((await f.create("1A")).statusCode, 201);
    const before = await f.database.prisma.unit.findUniqueOrThrow({ where: { id } });
    const duplicateId = await f.create("2A"); assert.equal(duplicateId.statusCode, 500);
    assert.deepEqual(duplicateId.json(), { detail: "An unexpected error occurred." });
    assert.deepEqual(await f.database.prisma.unit.findUniqueOrThrow({ where: { id } }), before);
  }, () => id);
});
