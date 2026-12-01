import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { before, test } from "node:test";

import type { FastifyInstance, FastifyServerOptions } from "fastify";
import { decodeJwt, decodeProtectedHeader } from "jose";

import { buildApp } from "../../src/app";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  createAccessTokenService,
  type AccessTokenService,
} from "../../src/modules/auth/access-token";
import {
  createPasswordService,
  type PasswordService,
} from "../../src/modules/auth/password";
import {
  EmailAlreadyExistsError,
  type AuthRepository,
  type AccountErasureCredentials,
  type CreateRefreshSessionInput,
  type CredentialUser,
  type EraseAccountInput,
  type EraseAccountResult,
  type PublicUser,
  type RevokeRefreshFamilyInput,
  type RotateRefreshSessionInput,
  type RotateRefreshSessionResult,
  type UserOrganizationAccess,
} from "../../src/modules/auth/repository";
import {
  createRefreshCredentialService,
  type RefreshCredentialService,
} from "../../src/modules/auth/refresh-credential";
import {
  createAuthService,
  REFRESH_FAMILY_TTL_SECONDS,
} from "../../src/modules/auth/service";
import type { OrganizationsService } from "../../src/modules/organizations/service";
import type { InvitationsService } from "../../src/modules/invitations/service";
import type { MembershipsService } from "../../src/modules/memberships/service";
import type { OrganizationRequestsService } from "../../src/modules/organization-requests/service";


const unusedInvitations: InvitationsService = {
  async createInvite() {
    throw new Error("Invitations should not be used by auth tests");
  },
  async listInvites() {
    throw new Error("Invitations should not be used by auth tests");
  },
  async revokeInvite() {
    throw new Error("Invitations should not be used by auth tests");
  },
  async claimInvite() {
    throw new Error("Invitations should not be used by auth tests");
  },
  async listMemberships() {
    throw new Error("Invitations should not be used by auth tests");
  },
};

const unusedOrganizations: OrganizationsService = {
  async listVisibleOrganizations() {
    throw new Error("Organizations should not be used by auth tests");
  },
  async getVisibleOrganization() {
    throw new Error("Organizations should not be used by auth tests");
  },
  async updateOrganization() {
    throw new Error("Organizations should not be used by auth tests");
  },
  async createUnit() {
    throw new Error("Organizations should not be used by auth tests");
  },
  async updateUnit() {
    throw new Error("Organizations should not be used by auth tests");
  },
  async deleteUnit() {
    throw new Error("Organizations should not be used by auth tests");
  },
  async deleteOrganization() {
    throw new Error("Organizations should not be used by auth tests");
  },
};

const unusedOrganizationRequests: OrganizationRequestsService = {
  async createRequest() {
    throw new Error("OrganizationRequests should not be used by auth tests");
  },
  async listOwnRequests() {
    throw new Error("Requester history should not be used by this test");
  },
  async withdrawOwnRequest() {
    throw new Error("Requester history should not be used by this test");
  },
  async listRequests() {
    throw new Error("OrganizationRequests should not be used by auth tests");
  },
  async reviewRequest() {
    throw new Error("OrganizationRequests should not be used by auth tests");
  },
};

const unusedMemberships: MembershipsService = {
  async assignMembership() {
    throw new Error("Memberships should not be used by auth tests");
  },
  async updateMembership() {
    throw new Error("Memberships should not be used by auth tests");
  },
};

interface StoredUser {
  anonymizedAt: Date | null;
  id: string;
  email: string | null;
  passwordHash: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

interface StoredMembership {
  membershipId: string;
  organizationId: string;
  organizationName: string | null;
  organizationAddress: string | null;
  unitId: string | null;
  unitNumber: string | null;
  type: "OWNER" | "TENANT";
  validFrom?: Date | null;
  validTo: Date | null;
}

interface StoredAdmin {
  organizationId: string;
  organizationName: string | null;
  organizationAddress: string | null;
}

interface StoredRefreshSession extends CreateRefreshSessionInput {
  revokedAt: Date | null;
}

class MemoryAuthRepository implements AuthRepository {
  async updateNameParts(userId: string, patch: { firstName?: string; lastName?: string }): Promise<PublicUser | null> {
    const user = this.users.get(userId);
    if (!user || user.anonymizedAt !== null || user.email === null) return null;
    Object.assign(user, patch);
    return { id: user.id, email: user.email, firstName: user.firstName ?? null, lastName: user.lastName ?? null };
  }
  readonly users = new Map<string, StoredUser>();
  readonly refreshSessions = new Map<string, StoredRefreshSession>();
  readonly memberships = new Map<string, StoredMembership>();
  readonly admins = new Map<string, StoredAdmin>();
  rotateCallCount = 0;
  revokeCallCount = 0;

  constructor(private readonly now: () => Date) {}

  async createPasswordUser(
    email: string,
    passwordHash: string,
  ): Promise<PublicUser> {
    if ([...this.users.values()].some((user) => user.email === email)) {
      throw new EmailAlreadyExistsError();
    }

    const user = {
      id: randomUUID(),
      email,
      passwordHash,
      anonymizedAt: null,
      firstName: null,
      lastName: null,
    };
    this.users.set(user.id, user);
    return {
      id: user.id,
      email: user.email,
      firstName: null,
      lastName: null,
    };
  }

  async createRefreshSession(
    input: CreateRefreshSessionInput,
  ): Promise<"created" | "invalid-user"> {
    const user = this.users.get(input.userId);

    if (
      user === undefined ||
      user.email === null ||
      user.passwordHash === null
    ) {
      return "invalid-user";
    }

    if (this.refreshSessions.has(input.tokenHash)) {
      throw new Error("Duplicate test refresh credential hash");
    }

    this.refreshSessions.set(input.tokenHash, { ...input, revokedAt: null });
    return "created";
  }

  async findCredentialsByEmail(email: string): Promise<CredentialUser | null> {
    const user = [...this.users.values()].find(
      (candidate) => candidate.email === email,
    );
    return user === undefined
      ? null
      : { id: user.id, passwordHash: user.passwordHash };
  }

  async findAccountErasureCredentials(
    userId: string,
  ): Promise<AccountErasureCredentials | null> {
    const user = this.users.get(userId);
    return user === undefined || user.anonymizedAt !== null
      ? null
      : { id: user.id, passwordHash: user.passwordHash, email: user.email };
  }

  async eraseAccount(
    input: EraseAccountInput,
  ): Promise<EraseAccountResult> {
    const user = this.users.get(input.userId);

    if (
      user === undefined ||
      user.anonymizedAt !== null ||
      user.passwordHash !== input.passwordHash
    ) {
      return "not-authorized";
    }

    const erasedAt = this.now();
    this.users.set(input.userId, {
      ...user,
      email: null,
      passwordHash: null,
      anonymizedAt: erasedAt,
    });
    this.deleteRefreshSessions(input.userId);
    return { kind: "erased", recipient: user.email, erasedAt };
  }

  async findPublicUserById(userId: string): Promise<PublicUser | null> {
    const user = this.users.get(userId);
    return user === undefined || user.anonymizedAt !== null
      ? null
      : {
          id: user.id,
          email: user.email,
          firstName: user.firstName ?? null,
          lastName: user.lastName ?? null,
        };
  }

  async findUserOrganizationAccess(
    userId: string,
    now: Date,
  ): Promise<UserOrganizationAccess> {
    const matches = (key: string): boolean => key.startsWith(`${userId}:`);

    return {
      memberships: [...this.memberships.entries()]
        .filter(
          ([key, membership]) =>
            matches(key) &&
            (membership.validFrom == null ||
              membership.validFrom.getTime() <= now.getTime()) &&
            (membership.validTo === null ||
              now.getTime() < membership.validTo.getTime()),
        )
        .map(([, membership]) => ({
          membershipId: membership.membershipId,
          organizationId: membership.organizationId,
          organizationName: membership.organizationName,
          organizationAddress: membership.organizationAddress,
          unitId: membership.unitId,
          unitNumber: membership.unitNumber,
          type: membership.type,
        })),
      admins: [...this.admins.entries()]
        .filter(([key]) => matches(key))
        .map(([, admin]) => ({
          organizationId: admin.organizationId,
          organizationName: admin.organizationName,
          organizationAddress: admin.organizationAddress,
        })),
    };
  }

  seedMembership(userId: string, membership: StoredMembership): void {
    this.memberships.set(
      `${userId}:${membership.organizationId}:${membership.unitId ?? ""}:${membership.unitNumber ?? ""}`,
      membership,
    );
  }

  seedAdmin(userId: string, admin: StoredAdmin): void {
    this.admins.set(`${userId}:${admin.organizationId}`, admin);
  }

  async rotateRefreshSession(
    input: RotateRefreshSessionInput,
  ): Promise<RotateRefreshSessionResult> {
    this.rotateCallCount += 1;
    const token = this.refreshSessions.get(input.tokenHash);

    if (token === undefined) {
      return { kind: "invalid" };
    }

    const rotatedAt = this.now();

    if (token.revokedAt !== null) {
      this.revokeFamily(token.familyId, rotatedAt);
      return {
        kind: "replay",
        familyId: token.familyId,
      };
    }

    const user = this.users.get(token.userId);

    if (rotatedAt.getTime() >= token.expiresAt.getTime() || user?.email == null) {
      if (user?.email === null) {
        this.revokeFamily(token.familyId, rotatedAt);
      }

      return { kind: "invalid" };
    }

    if (this.refreshSessions.has(input.successor.tokenHash)) {
      throw new Error("Duplicate test refresh credential hash");
    }

    token.revokedAt = rotatedAt;
    this.refreshSessions.set(input.successor.tokenHash, {
      ...input.successor,
      userId: token.userId,
      familyId: token.familyId,
      expiresAt: token.expiresAt,
      createdAt: rotatedAt,
      revokedAt: null,
    });
    return {
      kind: "rotated",
      expiresAt: token.expiresAt,
      userId: token.userId,
    };
  }

  async revokeRefreshFamily(input: RevokeRefreshFamilyInput): Promise<void> {
    this.revokeCallCount += 1;
    const token = this.refreshSessions.get(input.tokenHash);

    if (token !== undefined) {
      this.revokeFamily(token.familyId, this.now());
    }
  }

  async deleteExpiredRefreshFamilies() {
    return {
      summary: {
        processedFamilies: 0,
        deletedFamilies: 0,
        deletedGenerations: 0,
        busyFamilies: 0,
        failedFamilies: 0,
      },
      failures: [],
      lastFamilyId: null,
    };
  }

  add(user: StoredUser): void {
    this.users.set(user.id, user);
  }

  anonymize(userId: string): void {
    const user = this.users.get(userId);

    if (user === undefined) {
      throw new Error("Cannot anonymize a missing test user");
    }

    this.users.set(userId, {
      ...user,
      email: null,
      passwordHash: null,
      anonymizedAt: this.now(),
    });
    this.deleteRefreshSessions(userId);
  }

  delete(userId: string): void {
    this.users.delete(userId);

    this.deleteRefreshSessions(userId);
  }

  private deleteRefreshSessions(userId: string): void {
    for (const [tokenHash, session] of this.refreshSessions) {
      if (session.userId === userId) {
        this.refreshSessions.delete(tokenHash);
      }
    }
  }

  private revokeFamily(familyId: string, revokedAt: Date): void {
    for (const session of this.refreshSessions.values()) {
      if (session.familyId === familyId && session.revokedAt === null) {
        session.revokedAt = revokedAt;
      }
    }
  }
}

interface TestContext {
  app: FastifyInstance;
  accessTokens: AccessTokenService;
  currentDate: () => Date;
  refreshCredentials: RefreshCredentialService;
  repository: MemoryAuthRepository;
  setCurrentDate: (date: Date) => void;
}

interface TestAppOptions {
  documentationEnabled?: boolean;
  logger?: FastifyServerOptions["logger"];
  now?: Date;
}

let passwords: PasswordService;

before(async () => {
  passwords = await createPasswordService();
});

async function withTestApp(
  callback: (context: TestContext) => Promise<void>,
  options: TestAppOptions = {},
): Promise<void> {
  let currentDate = options.now ?? new Date("2026-08-03T12:00:00.000Z");
  const now = (): Date => currentDate;
  const repository = new MemoryAuthRepository(now);
  const accessTokens = createAccessTokenService(Buffer.alloc(32, 17), now);
  const refreshCredentials = createRefreshCredentialService();
  const auth = createAuthService({
    repository,
    passwords,
    accessTokens,
    refreshCredentials,
    now,
  });
  const app = buildApp({
    auth,
    organizations: unusedOrganizations,
    invitations: unusedInvitations,
    memberships: unusedMemberships,
    organizationRequests: unusedOrganizationRequests,
    database: { async ping(): Promise<void> {} },
    documentationEnabled: options.documentationEnabled ?? false,
    logger: options.logger ?? false,
  });
  await app.ready();

  try {
    await callback({
      app,
      accessTokens,
      currentDate: now,
      refreshCredentials,
      repository,
      setCurrentDate(date) {
        currentDate = date;
      },
    });
  } finally {
    await app.close();
  }
}

test("1.2-A: registration canonicalizes email, returns no token, and rejects duplicates", async () => {
  await withTestApp(async ({ app, repository }) => {
    const firstResponse = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "  New.User@Example.COM  ",
        password: "password-123",
      },
    });
    const user = firstResponse.json<{ id: string; email: string }>();

    assert.equal(firstResponse.statusCode, 201);
    assert.match(user.id, /^[0-9a-f-]{36}$/u);
    assert.deepEqual(user, { id: user.id, email: "new.user@example.com" });
    assert.deepEqual(Object.keys(user).sort(), ["email", "id"]);
    assert.equal(firstResponse.headers["set-cookie"], undefined);

    const duplicateResponse = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "NEW.USER@example.com",
        password: "another-password",
      },
    });

    assert.equal(duplicateResponse.statusCode, 409);
    assert.deepEqual(duplicateResponse.json(), {
      detail: "An account with this email already exists.",
    });

    const unauthenticatedResponse = await app.inject({
      method: "GET",
      url: "/auth/me",
    });
    assert.equal(unauthenticatedResponse.statusCode, 401);
    assert.equal(repository.refreshSessions.size, 0);
  });
});

test("1.3-A: registration validates email, password length, and unknown fields", async () => {
  await withTestApp(async ({ app }) => {
    const invalidPayloads = [
      { email: "not-an-email", password: "password" },
      { email: "user@example.com", password: "short" },
      { email: "user@example.com", password: "x".repeat(129) },
      { email: "user@example.com", password: "\u{1f600}".repeat(7) },
      { email: "user@example.com", password: "\u{1f600}".repeat(129) },
      { email: "user@example.com", password: `password-${"\ud800"}` },
      { email: "user@example.com", password: "password", role: "admin" },
    ];

    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload,
      });

      assert.equal(response.statusCode, 400);
      assert.deepEqual(response.json(), {
        detail: "The request contains invalid input.",
      });
    }

    for (const [email, password] of [
      ["minimum@example.com", "x".repeat(8)],
      ["maximum@example.com", "x".repeat(128)],
      ["unicode-minimum@example.com", "\u{1f600}".repeat(8)],
      ["unicode-maximum@example.com", "\u{1f600}".repeat(128)],
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password },
      });
      assert.equal(response.statusCode, 201);
    }
  });
});

test("passwords are not trimmed or normalized", async () => {
  await withTestApp(async ({ app }) => {
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "spaces@example.com", password: "  password  " },
    });

    const exactResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "spaces@example.com", password: "  password  " },
    });
    const trimmedResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "spaces@example.com", password: "password" },
    });

    assert.equal(exactResponse.statusCode, 200);
    assert.equal(trimmedResponse.statusCode, 401);

    const composedPassword = `password-${"\u00e9"}`;
    const decomposedPassword = `password-${"e\u0301"}`;
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "unicode@example.com", password: composedPassword },
    });
    const normalizedResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "unicode@example.com", password: decomposedPassword },
    });
    assert.equal(normalizedResponse.statusCode, 401);
  });
});

test("1.6-A: login creates a fixed refresh family and returns the exact no-store token bundle", async () => {
  await withTestApp(async ({ app, currentDate, refreshCredentials, repository }) => {
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "memberless@example.com", password: "password-123" },
    });
    const registeredUser = registration.json<{ id: string; email: string }>();
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: " MEMBERLESS@EXAMPLE.COM ",
        password: "password-123",
      },
    });
    const body = response.json<{
      accessToken: string;
      refreshToken: string;
      tokenType: string;
      expiresIn: number;
      refreshExpiresAt: string;
    }>();
    const header = decodeProtectedHeader(body.accessToken);
    const payload = decodeJwt(body.accessToken);

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(body.tokenType, "Bearer");
    assert.equal(body.expiresIn, ACCESS_TOKEN_TTL_SECONDS);
    assert.equal(body.refreshToken.length, 43);
    assert.equal(
      body.refreshExpiresAt,
      new Date(
        currentDate().getTime() + REFRESH_FAMILY_TTL_SECONDS * 1_000,
      ).toISOString(),
    );
    assert.deepEqual(Object.keys(body).sort(), [
      "accessToken",
      "expiresIn",
      "refreshExpiresAt",
      "refreshToken",
      "tokenType",
    ]);
    assert.equal(response.headers["set-cookie"], undefined);
    assert.equal(repository.refreshSessions.size, 1);
    const storedSession = [...repository.refreshSessions.values()][0];
    assert.equal(
      storedSession.tokenHash,
      refreshCredentials.hash(body.refreshToken),
    );
    assert.notEqual(storedSession.tokenHash, body.refreshToken);
    assert.equal(storedSession.revokedAt, null);
    assert.deepEqual(header, { alg: "HS256", typ: "at+jwt" });
    assert.deepEqual(Object.keys(payload).sort(), [
      "aud",
      "exp",
      "iat",
      "iss",
      "sub",
    ]);
    assert.equal(payload.sub, registeredUser.id);
    assert.equal(payload.iss, "agora-core");
    assert.equal(payload.aud, "agora-core-api");
    assert.equal(payload.exp! - payload.iat!, ACCESS_TOKEN_TTL_SECONDS);

    const meResponse = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `bearer ${body.accessToken}` },
    });
    assert.equal(meResponse.statusCode, 200);
    assert.deepEqual(meResponse.json(), {
      ...registeredUser,
      name: null,
      firstName: null,
      lastName: null,
      organizations: [],
    });
  });
});

test("1.7-A: refresh rotates once, preserves fixed expiry, and replay revokes the family", async () => {
  await withTestApp(async ({ app, currentDate, repository, setCurrentDate }) => {
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "rotate@example.com", password: "password-123" },
    });
    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "rotate@example.com", password: "password-123" },
    });
    const login = loginResponse.json<{
      accessToken: string;
      refreshToken: string;
      refreshExpiresAt: string;
    }>();
    setCurrentDate(
      new Date(currentDate().getTime() + 7 * 24 * 60 * 60 * 1_000),
    );
    const refreshResponse = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: login.refreshToken },
    });
    const refreshed = refreshResponse.json<{
      accessToken: string;
      expiresIn: number;
      refreshToken: string;
      refreshExpiresAt: string;
      tokenType: string;
    }>();

    assert.equal(refreshResponse.statusCode, 200);
    assert.equal(refreshResponse.headers["cache-control"], "no-store");
    assert.equal(refreshResponse.headers["set-cookie"], undefined);
    assert.notEqual(refreshed.accessToken, "");
    assert.notEqual(refreshed.refreshToken, login.refreshToken);
    assert.equal(refreshed.refreshExpiresAt, login.refreshExpiresAt);
    assert.deepEqual(Object.keys(refreshed).sort(), [
      "accessToken",
      "expiresIn",
      "refreshExpiresAt",
      "refreshToken",
      "tokenType",
    ]);
    assert.equal(repository.refreshSessions.size, 2);
    assert.equal(
      [...repository.refreshSessions.values()].filter(
        (session) => session.revokedAt === null,
      ).length,
      1,
    );

    const replayResponse = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: login.refreshToken },
    });
    assert.equal(replayResponse.statusCode, 401);
    assert.deepEqual(replayResponse.json(), {
      detail: "Refresh credential is invalid.",
    });
    assert.equal(replayResponse.headers["www-authenticate"], undefined);
    assert.equal(
      [...repository.refreshSessions.values()].every(
        (session) => session.revokedAt !== null,
      ),
      true,
    );

    const revokedSuccessorResponse = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: refreshed.refreshToken },
    });
    assert.equal(revokedSuccessorResponse.statusCode, 401);
    assert.deepEqual(revokedSuccessorResponse.json(), replayResponse.json());
  });
});

test("refresh failures use one response for unknown, expired, anonymized, and deleted users", async () => {
  await withTestApp(async ({ app, repository, setCurrentDate }) => {
    async function login(email: string): Promise<{
      refreshExpiresAt: string;
      refreshToken: string;
      userId: string;
    }> {
      const registration = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password: "password-123" },
      });
      const userId = registration.json<{ id: string }>().id;
      const response = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: "password-123" },
      });
      const body = response.json<{
        refreshExpiresAt: string;
        refreshToken: string;
      }>();
      return { ...body, userId };
    }

    const expired = await login("expired@example.com");
    const anonymized = await login("anonymous@example.com");
    const deleted = await login("deleted-refresh@example.com");
    repository.anonymize(anonymized.userId);
    repository.delete(deleted.userId);

    const immediatelyInvalidTokens = [
      Buffer.alloc(32, 99).toString("base64url"),
      anonymized.refreshToken,
      deleted.refreshToken,
    ];

    async function assertInvalid(refreshToken: string): Promise<void> {
      const response = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken },
      });
      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.json(), {
        detail: "Refresh credential is invalid.",
      });
      assert.equal(response.headers["www-authenticate"], undefined);
    }

    for (const refreshToken of immediatelyInvalidTokens) {
      await assertInvalid(refreshToken);
    }

    setCurrentDate(new Date(expired.refreshExpiresAt));
    await assertInvalid(expired.refreshToken);
  });
});

test("logout is idempotent, family-scoped, and leaves issued access tokens valid", async () => {
  await withTestApp(async ({ app, setCurrentDate }) => {
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "families@example.com", password: "password-123" },
    });
    const user = registration.json<{ id: string; email: string }>();

    async function login(): Promise<{
      accessToken: string;
      refreshExpiresAt: string;
      refreshToken: string;
    }> {
      const response = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: user.email, password: "password-123" },
      });
      return response.json<{
        accessToken: string;
        refreshExpiresAt: string;
        refreshToken: string;
      }>();
    }

    const first = await login();
    const second = await login();
    const expired = await login();
    const firstRotation = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: first.refreshToken },
    });
    const firstSuccessor = firstRotation.json<{ refreshToken: string }>();
    assert.equal(firstRotation.statusCode, 200);

    for (const refreshToken of [first.refreshToken, first.refreshToken]) {
      const response = await app.inject({
        method: "POST",
        url: "/auth/logout",
        payload: { refreshToken },
      });
      assert.equal(response.statusCode, 204);
      assert.equal(response.payload, "");
    }

    const firstFamilyRefresh = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: firstSuccessor.refreshToken },
    });
    const secondFamilyRefresh = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: second.refreshToken },
    });
    const secondSuccessor = secondFamilyRefresh.json<{ refreshToken: string }>();
    const existingAccessToken = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${first.accessToken}` },
    });
    const unknownLogout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      payload: { refreshToken: Buffer.alloc(32, 77).toString("base64url") },
    });
    const activeLogout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      payload: { refreshToken: secondSuccessor.refreshToken },
    });

    assert.equal(firstFamilyRefresh.statusCode, 401);
    assert.equal(secondFamilyRefresh.statusCode, 200);
    assert.equal(existingAccessToken.statusCode, 200);
    assert.deepEqual(existingAccessToken.json(), {
      ...user,
      name: null,
      firstName: null,
      lastName: null,
      organizations: [],
    });
    assert.equal(unknownLogout.statusCode, 204);
    assert.equal(activeLogout.statusCode, 204);

    setCurrentDate(new Date(expired.refreshExpiresAt));
    const expiredLogout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      payload: { refreshToken: expired.refreshToken },
    });
    assert.equal(expiredLogout.statusCode, 204);
  });
});

test("refresh and logout reject malformed bodies before repository access", async () => {
  await withTestApp(async ({ app, repository }) => {
    const canonical = Buffer.alloc(32).toString("base64url");
    const noncanonical = `${canonical.slice(0, -1)}B`;
    const invalidPayloads = [
      {},
      { refreshToken: "short" },
      { refreshToken: ` ${canonical}` },
      { refreshToken: noncanonical },
      { refreshToken: canonical, extra: true },
    ];

    for (const url of ["/auth/refresh", "/auth/logout"]) {
      for (const payload of invalidPayloads) {
        const response = await app.inject({ method: "POST", url, payload });
        assert.equal(response.statusCode, 400);
        assert.deepEqual(response.json(), {
          detail: "The request contains invalid input.",
        });
      }

      const malformedJson = await app.inject({
        method: "POST",
        url,
        headers: { "content-type": "application/json" },
        payload: '{"refreshToken":',
      });
      assert.equal(malformedJson.statusCode, 400);
      assert.deepEqual(malformedJson.json(), {
        detail: "The request contains invalid input.",
      });
    }

    assert.equal(repository.rotateCallCount, 0);
    assert.equal(repository.revokeCallCount, 0);
  });
});

test("1.5-A: credential failures share one response for unknown, wrong, and null hashes", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "known@example.com", password: "correct-password" },
    });
    assert.equal(registered.statusCode, 201);
    repository.add({
      anonymizedAt: null,
      id: randomUUID(),
      email: "oauth-only@example.com",
      passwordHash: null,
    });

    const payloads = [
      { email: "missing@example.com", password: "wrong-password" },
      { email: "known@example.com", password: "wrong-password" },
      { email: "oauth-only@example.com", password: "wrong-password" },
    ];

    for (const payload of payloads) {
      const response = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload,
      });

      assert.equal(response.statusCode, 401);
      assert.deepEqual(response.json(), {
        detail: "Email or password is incorrect.",
      });
      assert.equal(response.headers["www-authenticate"], undefined);
    }
  });
});

test("bearer middleware distinguishes missing and invalid credentials", async () => {
  await withTestApp(async ({ app, accessTokens, repository }) => {
    const missingCredentials = await app.inject({
      method: "GET",
      url: "/auth/me",
    });
    const wrongScheme = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Basic abc" },
    });
    const invalidToken = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Bearer definitely-not-a-jwt" },
    });
    const malformedBearer = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: "Bearer token with spaces" },
    });
    const missingErasureCredentials = await app.inject({
      method: "POST",
      url: "/auth/account-erasure",
      payload: { password: "password-123" },
    });
    const invalidErasureToken = await app.inject({
      method: "POST",
      url: "/auth/account-erasure",
      headers: { authorization: "Bearer definitely-not-a-jwt" },
      payload: { password: "password-123" },
    });

    assert.equal(missingCredentials.statusCode, 401);
    assert.equal(
      missingCredentials.headers["www-authenticate"],
      'Bearer realm="agora-core"',
    );
    assert.equal(
      wrongScheme.headers["www-authenticate"],
      'Bearer realm="agora-core"',
    );
    assert.equal(
      invalidToken.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
    assert.equal(
      malformedBearer.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
    assert.equal(missingErasureCredentials.statusCode, 401);
    assert.equal(
      missingErasureCredentials.headers["www-authenticate"],
      'Bearer realm="agora-core"',
    );
    assert.equal(invalidErasureToken.statusCode, 401);
    assert.equal(
      invalidErasureToken.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
    assert.deepEqual(invalidToken.json(), { detail: "Not authenticated." });

    const userId = randomUUID();
    repository.add({
      anonymizedAt: null,
      id: userId,
      email: "deleted@example.com",
      passwordHash: null,
    });
    const deletedUserToken = await accessTokens.issue(userId);
    repository.delete(userId);
    const deletedUserResponse = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${deletedUserToken}` },
    });

    assert.equal(deletedUserResponse.statusCode, 401);
    assert.equal(
      deletedUserResponse.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
  });
});

test("GET /auth/me rejects a valid token after account anonymization", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registrationResponse = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "anonymized@example.com",
        password: "password-123",
      },
    });
    const user = registrationResponse.json<{ id: string; email: string }>();
    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "anonymized@example.com",
        password: "password-123",
      },
    });
    const { accessToken } = loginResponse.json<{ accessToken: string }>();

    repository.anonymize(user.id);

    const response = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const protectedResponse = await app.inject({
      method: "GET",
      url: "/organizations",
      headers: { authorization: `Bearer ${accessToken}` },
    });

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { detail: "Not authenticated." });
    assert.equal(
      response.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
    assert.equal(protectedResponse.statusCode, 401);
    assert.deepEqual(protectedResponse.json(), { detail: "Not authenticated." });
    assert.equal(
      protectedResponse.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
  });
});

test("10.5-A: POST /auth/account-erasure pseudonymizes the account and invalidates credentials", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registrationResponse = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "erase-me@example.com",
        password: "password-123",
      },
    });
    const user = registrationResponse.json<{ id: string; email: string }>();
    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: user.email,
        password: "password-123",
      },
    });
    const login = loginResponse.json<{
      accessToken: string;
      refreshToken: string;
    }>();

    const response = await app.inject({
      method: "POST",
      url: "/auth/account-erasure",
      headers: { authorization: `Bearer ${login.accessToken}` },
      payload: { password: "password-123" },
    });

    assert.equal(response.statusCode, 204);
    assert.equal(response.payload, "");
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["www-authenticate"], undefined);
    assert.equal(repository.users.get(user.id)?.email, null);
    assert.equal(repository.users.get(user.id)?.passwordHash, null);
    assert.notEqual(repository.users.get(user.id)?.anonymizedAt, null);
    assert.equal(repository.refreshSessions.size, 0);

    const accessResponse = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${login.accessToken}` },
    });
    const refreshResponse = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: login.refreshToken },
    });

    assert.equal(accessResponse.statusCode, 401);
    assert.deepEqual(accessResponse.json(), { detail: "Not authenticated." });
    assert.equal(
      accessResponse.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
    assert.equal(refreshResponse.statusCode, 401);
    assert.deepEqual(refreshResponse.json(), {
      detail: "Refresh credential is invalid.",
    });
    assert.equal(refreshResponse.headers["www-authenticate"], undefined);

    const retryLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: user.email, password: "password-123" },
    });
    assert.equal(retryLogin.statusCode, 401);
  });
});

test("10.4-A: account erasure uses a generic authorization failure without a bearer challenge", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registrationResponse = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "wrong-erasure-password@example.com",
        password: "password-123",
      },
    });
    const user = registrationResponse.json<{ id: string; email: string }>();
    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: user.email, password: "password-123" },
    });
    const { accessToken, refreshToken } = loginResponse.json<{
      accessToken: string;
      refreshToken: string;
    }>();

    const response = await app.inject({
      method: "POST",
      url: "/auth/account-erasure",
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { password: "wrong-password" },
    });

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), {
      detail: "Account erasure could not be authorized.",
    });
    assert.equal(response.headers["www-authenticate"], undefined);
    assert.equal(repository.users.get(user.id)?.email, user.email);
    assert.equal(repository.users.get(user.id)?.anonymizedAt, null);
    assert.equal(repository.refreshSessions.size, 1);

    const meResponse = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    assert.equal(meResponse.statusCode, 200);
    const refreshResponse = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken },
    });
    assert.equal(refreshResponse.statusCode, 200);
  });
});

test("account erasure rejects malformed bodies before erasure", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registrationResponse = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: "malformed-erasure@example.com",
        password: "password-123",
      },
    });
    const user = registrationResponse.json<{ id: string; email: string }>();
    const loginResponse = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: user.email, password: "password-123" },
    });
    const { accessToken } = loginResponse.json<{ accessToken: string }>();
    const invalidPayloads = [
      {},
      { password: "short" },
      { password: "password-123", extra: true },
      { password: null },
    ];

    for (const payload of invalidPayloads) {
      const response = await app.inject({
        method: "POST",
        url: "/auth/account-erasure",
        headers: { authorization: `Bearer ${accessToken}` },
        payload,
      });

      assert.equal(response.statusCode, 400);
      assert.deepEqual(response.json(), {
        detail: "The request contains invalid input.",
      });
    }

    const malformedJson = await app.inject({
      method: "POST",
      url: "/auth/account-erasure",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      payload: '{"password":',
    });

    assert.equal(malformedJson.statusCode, 400);
    assert.deepEqual(malformedJson.json(), {
      detail: "The request contains invalid input.",
    });
    assert.equal(repository.users.get(user.id)?.anonymizedAt, null);
    assert.equal(repository.refreshSessions.size, 1);
  });
});

test("GET /auth/me merges memberships and admin rights across organizations", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "owner.admin@example.com", password: "password-123" },
    });
    const userId = registration.json<{ id: string }>().id;
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: "owner.admin@example.com",
        password: "password-123",
      },
    });
    const { accessToken } = login.json<{ accessToken: string }>();

    repository.add({
      id: userId,
      email: "owner.admin@example.com",
      passwordHash: null,
      firstName: "Ada",
      lastName: "Lovelace",
      anonymizedAt: null,
    });
    repository.seedMembership(userId, {
      membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      organizationId: "11111111-1111-4111-8111-111111111111",
      organizationName: "Alpha Tower",
      organizationAddress: "1 Main St",
      unitId: "22222222-2222-4222-8222-222222222222",
      unitNumber: "3B",
      type: "OWNER",
      validTo: null,
    });
    repository.seedAdmin(userId, {
      organizationId: "11111111-1111-4111-8111-111111111111",
      organizationName: "Alpha Tower",
      organizationAddress: "1 Main St",
    });
    repository.seedMembership(userId, {
      membershipId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      organizationId: "33333333-3333-4333-8333-333333333333",
      organizationName: "Beta Gardens",
      organizationAddress: "9 Elm Ave",
      unitId: "44444444-4444-4444-8444-444444444444",
      unitNumber: "1A",
      type: "TENANT",
      validTo: null,
    });
    repository.seedAdmin(userId, {
      organizationId: "55555555-5555-4555-8555-555555555555",
      organizationName: "Gamma Lofts",
      organizationAddress: "5 Oak Rd",
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      id: userId,
      name: "Ada Lovelace",
      firstName: "Ada",
      lastName: "Lovelace",
      email: "owner.admin@example.com",
      organizations: [
        {
          organizationId: "11111111-1111-4111-8111-111111111111",
          organizationName: "Alpha Tower",
          organizationAddress: "1 Main St",
          isAdmin: true,
          memberships: [
            {
              membershipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              unitRole: "OWNER",
              unit: "3B",
              unitId: "22222222-2222-4222-8222-222222222222",
            },
          ],
        },
        {
          organizationId: "33333333-3333-4333-8333-333333333333",
          organizationName: "Beta Gardens",
          organizationAddress: "9 Elm Ave",
          isAdmin: false,
          memberships: [
            {
              membershipId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              unitRole: "TENANT",
              unit: "1A",
              unitId: "44444444-4444-4444-8444-444444444444",
            },
          ],
        },
        {
          organizationId: "55555555-5555-4555-8555-555555555555",
          organizationName: "Gamma Lofts",
          organizationAddress: "5 Oak Rd",
          isAdmin: true,
          memberships: [],
        },
      ],
    });
  });
});

test("GET /auth/me excludes ended memberships and keeps active ones until their future end", async () => {
  await withTestApp(async ({ app, repository, setCurrentDate }) => {
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "timed@example.com", password: "password-123" },
    });
    const userId = registration.json<{ id: string }>().id;
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "timed@example.com", password: "password-123" },
    });
    const { accessToken } = login.json<{ accessToken: string }>();

    repository.seedMembership(userId, {
      membershipId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      organizationId: "11111111-1111-4111-8111-111111111111",
      organizationName: "Ended Co",
      organizationAddress: null,
      unitId: null,
      unitNumber: null,
      type: "OWNER",
      validTo: new Date("2026-01-01T00:00:00.000Z"),
    });
    repository.seedMembership(userId, {
      membershipId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      organizationId: "22222222-2222-4222-8222-222222222222",
      organizationName: "Future Co",
      organizationAddress: null,
      unitId: "66666666-6666-4666-8666-666666666666",
      unitNumber: "2A",
      type: "TENANT",
      validTo: new Date("2027-01-01T00:00:00.000Z"),
    });

    async function membershipsFor(token: string): Promise<unknown> {
      const response = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.statusCode, 200);
      return response.json();
    }

    assert.deepEqual(await membershipsFor(accessToken), {
      id: userId,
      name: null,
      firstName: null,
      lastName: null,
      email: "timed@example.com",
      organizations: [
        {
          organizationId: "22222222-2222-4222-8222-222222222222",
          organizationName: "Future Co",
          organizationAddress: null,
          isAdmin: false,
          memberships: [
            {
              membershipId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
              unitRole: "TENANT",
              unit: "2A",
              unitId: "66666666-6666-4666-8666-666666666666",
            },
          ],
        },
      ],
    });

    setCurrentDate(new Date("2027-01-01T00:00:00.000Z"));

    const laterLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "timed@example.com", password: "password-123" },
    });
    const laterAccessToken = laterLogin.json<{ accessToken: string }>()
      .accessToken;

    assert.deepEqual(await membershipsFor(laterAccessToken), {
      id: userId,
      name: null,
      firstName: null,
      lastName: null,
      email: "timed@example.com",
      organizations: [],
    });
  });
});

test("GET /auth/me excludes future memberships until their exact start", async () => {
  await withTestApp(async ({ app, repository, currentDate, setCurrentDate }) => {
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "future-member@example.com", password: "password-123" },
    });
    const userId = registration.json<{ id: string }>().id;
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "future-member@example.com", password: "password-123" },
    });
    const headers = {
      authorization: `Bearer ${login.json<{ accessToken: string }>().accessToken}`,
    };
    const startsAt = new Date(currentDate().getTime() + 1);
    const endsAt = new Date(startsAt.getTime() + 1);
    const organizationId = randomUUID();
    const membershipId = randomUUID();
    const unitId = randomUUID();
    repository.seedMembership(userId, {
      membershipId,
      organizationId,
      organizationName: "Future building",
      organizationAddress: null,
      unitId,
      unitNumber: "1A",
      type: "TENANT",
      validFrom: startsAt,
      validTo: endsAt,
    });

    const beforeStart = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(beforeStart.statusCode, 200);
    assert.deepEqual(beforeStart.json().organizations, []);

    setCurrentDate(startsAt);
    const atStart = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(atStart.statusCode, 200);
    assert.deepEqual(atStart.json().organizations, [{
      organizationId,
      organizationName: "Future building",
      organizationAddress: null,
      isAdmin: false,
      memberships: [{ membershipId, unitRole: "TENANT", unit: "1A", unitId }],
    }]);

    setCurrentDate(endsAt);
    const atEnd = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(atEnd.statusCode, 200);
    assert.deepEqual(atEnd.json().organizations, []);
  });
});

test("GET /auth/me composes the display name from stored name parts", async () => {
  await withTestApp(async ({ app, repository }) => {
    async function meFor(
      email: string,
      name: {
        firstName?: string | null;
        lastName?: string | null;
      },
    ): Promise<unknown> {
      const registration = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password: "password-123" },
      });
      const userId = registration.json<{ id: string }>().id;
      const login = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: "password-123" },
      });
      const { accessToken } = login.json<{ accessToken: string }>();
      repository.add({
        id: userId,
        email,
        passwordHash: null,
        firstName: name.firstName ?? null,
        lastName: name.lastName ?? null,
        anonymizedAt: null,
      });
      const response = await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      assert.equal(response.statusCode, 200);
      return response.json();
    }

    const both = (await meFor("both@example.com", {
      firstName: "Ada",
      lastName: "Lovelace",
    })) as { name: string | null };
    const firstOnly = (await meFor("first@example.com", {
      firstName: "Katherine",
    })) as { name: string | null };
    const lastOnly = (await meFor("last@example.com", {
      lastName: "Johnson",
    })) as { name: string | null };
    const neither = (await meFor("neither@example.com", {})) as {
      name: string | null;
    };

    assert.equal(both.name, "Ada Lovelace");
    assert.equal(firstOnly.name, "Katherine");
    assert.equal(lastOnly.name, "Johnson");
    assert.equal(neither.name, null);
  });
});

test("GET /auth/me returns every active membership grouped by organization", async () => {
  await withTestApp(async ({ app, repository }) => {
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "multiunit@example.com", password: "password-123" },
    });
    const userId = registration.json<{ id: string }>().id;
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "multiunit@example.com", password: "password-123" },
    });
    const { accessToken } = login.json<{ accessToken: string }>();

    repository.seedMembership(userId, {
      membershipId: "55555555-5555-4555-8555-555555555555",
      organizationId: "11111111-1111-4111-8111-111111111111",
      organizationName: "Delta Works",
      organizationAddress: null,
      unitId: "44444444-4444-4444-8444-444444444444",
      unitNumber: "10",
      type: "OWNER",
      validTo: null,
    });
    repository.seedMembership(userId, {
      membershipId: "66666666-6666-4666-8666-666666666666",
      organizationId: "11111111-1111-4111-8111-111111111111",
      organizationName: "Delta Works",
      organizationAddress: null,
      unitId: "22222222-2222-4222-8222-222222222222",
      unitNumber: "1A",
      type: "TENANT",
      validTo: null,
    });

    const response = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      id: userId,
      name: null,
      firstName: null,
      lastName: null,
      email: "multiunit@example.com",
      organizations: [
        {
          organizationId: "11111111-1111-4111-8111-111111111111",
          organizationName: "Delta Works",
          organizationAddress: null,
          isAdmin: false,
          memberships: [
            {
              membershipId: "55555555-5555-4555-8555-555555555555",
              unitRole: "OWNER",
              unit: "10",
              unitId: "44444444-4444-4444-8444-444444444444",
            },
            {
              membershipId: "66666666-6666-4666-8666-666666666666",
              unitRole: "TENANT",
              unit: "1A",
              unitId: "22222222-2222-4222-8222-222222222222",
            },
          ],
        },
      ],
    });
  });
});

test("authentication secrets are not written to request logs", async () => {
  const logChunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback): void {
      logChunks.push(String(chunk));
      callback();
    },
  });
  const rawPassword = "log-test-password-814";
  const forbiddenValues = [rawPassword];
  let userId = "";

  await withTestApp(
    async ({ app, refreshCredentials }) => {
      const registrationResponse = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email: "logs@example.com", password: rawPassword },
      });
      userId = registrationResponse.json<{ id: string }>().id;
      const loginResponse = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: "logs@example.com", password: rawPassword },
      });
      const login = loginResponse.json<{
        accessToken: string;
        refreshToken: string;
      }>();
      const loginRefreshHash = refreshCredentials.hash(login.refreshToken);
      assert.notEqual(loginRefreshHash, null);
      forbiddenValues.push(
        login.accessToken,
        login.refreshToken,
        loginRefreshHash ?? "",
      );
      await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { authorization: `Bearer ${login.accessToken}` },
      });
      const refreshResponse = await app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken: login.refreshToken },
      });
      const refreshed = refreshResponse.json<{
        accessToken: string;
        refreshToken: string;
      }>();
      const successorHash = refreshCredentials.hash(refreshed.refreshToken);
      assert.notEqual(successorHash, null);
      forbiddenValues.push(
        refreshed.accessToken,
        refreshed.refreshToken,
        successorHash ?? "",
      );
      await app.inject({
        method: "POST",
        url: "/auth/refresh",
        payload: { refreshToken: login.refreshToken },
      });
      const erasureResponse = await app.inject({
        method: "POST",
        url: "/auth/account-erasure",
        headers: { authorization: `Bearer ${refreshed.accessToken}` },
        payload: { password: rawPassword },
      });
      assert.equal(erasureResponse.statusCode, 204);
    },
    { logger: { level: "info", stream } },
  );

  const logs = logChunks.join("");
  for (const value of forbiddenValues) {
    assert.notEqual(value, "");
    assert.equal(logs.includes(value), false);
  }
  assert.notEqual(userId, "");
  assert.equal(logs.includes(userId), false);

  const replayRecords = logs
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record.event === "refresh_credential_replay");
  assert.equal(replayRecords.length, 1);
  assert.equal("userId" in replayRecords[0], false);
  assert.match(String(replayRecords[0].familyId), /^[0-9a-f-]{36}$/u);
  assert.equal(typeof replayRecords[0].requestId, "string");
});

test("OpenAPI documents public session routes and bearer protection for me", async () => {
  await withTestApp(
    async ({ app }) => {
      const schema = app.swagger();

      if (!("openapi" in schema)) {
        assert.fail("Expected an OpenAPI 3 document");
      }

      assert.deepEqual(schema.paths?.["/auth/me"]?.patch?.security, [{ CoreAccessToken: [] }]);
      for (const code of ["200", "400", "401", "503"]) assert.ok(schema.paths?.["/auth/me"]?.patch?.responses?.[code]);
      assert.ok(schema.paths?.["/auth/register"]?.post);
      assert.ok(schema.paths?.["/auth/login"]?.post);
      assert.ok(schema.paths?.["/auth/refresh"]?.post);
      assert.ok(schema.paths?.["/auth/logout"]?.post);
      assert.ok(schema.paths?.["/auth/account-erasure"]?.post);
      assert.deepEqual(schema.paths?.["/auth/me"]?.get?.security, [
        { CoreAccessToken: [] },
      ]);
      assert.deepEqual(
        schema.paths?.["/auth/account-erasure"]?.post?.security,
        [{ CoreAccessToken: [] }],
      );
      assert.equal(
        schema.paths?.["/auth/register"]?.post?.security,
        undefined,
      );
      assert.equal(schema.paths?.["/auth/login"]?.post?.security, undefined);
      assert.equal(schema.paths?.["/auth/refresh"]?.post?.security, undefined);
      assert.equal(schema.paths?.["/auth/logout"]?.post?.security, undefined);
      assert.ok(schema.paths?.["/auth/refresh"]?.post?.responses?.["401"]);
      assert.ok(schema.paths?.["/auth/logout"]?.post?.responses?.["204"]);
      assert.ok(
        schema.paths?.["/auth/account-erasure"]?.post?.responses?.["204"],
      );

      function asRecord(
        value: unknown,
        description: string,
      ): Record<string, unknown> {
        assert.equal(typeof value, "object", description);
        assert.notEqual(value, null, description);
        return value as Record<string, unknown>;
      }

      function assertNoStoreResponse(
        documentedResponse: unknown,
        description = "Prevents storage of issued credentials.",
      ): void {
        const response = asRecord(documentedResponse, "documented response");
        const headers = asRecord(response.headers, "response headers");
        assert.deepEqual(headers["Cache-Control"], {
          description,
          schema: { type: "string", enum: ["no-store"] },
        });
      }

      function assertRefreshRequest(documentedRequest: unknown): void {
        const request = asRecord(documentedRequest, "documented request");
        const content = asRecord(request.content, "request content");
        const json = asRecord(content["application/json"], "JSON content");
        const body = asRecord(json.schema, "request body schema");
        const properties = asRecord(body.properties, "request properties");
        const refreshToken = asRecord(
          properties.refreshToken,
          "refresh credential property",
        );

        assert.deepEqual(body.required, ["refreshToken"]);
        assert.equal(body.additionalProperties, false);
        assert.deepEqual(
          {
            type: refreshToken.type,
            minLength: refreshToken.minLength,
            maxLength: refreshToken.maxLength,
            pattern: refreshToken.pattern,
          },
          {
            type: "string",
            minLength: 43,
            maxLength: 43,
            pattern: "^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$",
          },
        );
      }

      assertNoStoreResponse(
        schema.paths?.["/auth/login"]?.post?.responses?.["200"],
      );
      assertNoStoreResponse(
        schema.paths?.["/auth/refresh"]?.post?.responses?.["200"],
      );
      assertRefreshRequest(
        schema.paths?.["/auth/refresh"]?.post?.requestBody,
      );
      assertRefreshRequest(
        schema.paths?.["/auth/logout"]?.post?.requestBody,
      );
      const erasureRequest = asRecord(
        schema.paths?.["/auth/account-erasure"]?.post?.requestBody,
        "account-erasure request",
      );
      const erasureContent = asRecord(
        erasureRequest.content,
        "account-erasure request content",
      );
      const erasureJson = asRecord(
        erasureContent["application/json"],
        "account-erasure JSON content",
      );
      const erasureBody = asRecord(
        erasureJson.schema,
        "account-erasure request body schema",
      );
      const erasureProperties = asRecord(
        erasureBody.properties,
        "account-erasure request properties",
      );
      assert.deepEqual(erasureBody.required, ["password"]);
      assert.equal(erasureBody.additionalProperties, false);
      assert.equal(
        asRecord(erasureProperties.password, "account-erasure password").type,
        "string",
      );
      assertNoStoreResponse(
        schema.paths?.["/auth/account-erasure"]?.post?.responses?.["204"],
        "Prevents storage of the account-erasure response.",
      );
      assert.deepEqual(schema.components?.securitySchemes?.CoreAccessToken, {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Core HS256 access token.",
      });
      assert.deepEqual(
        Object.keys(schema.components?.securitySchemes ?? {}),
        ["CoreAccessToken"],
      );
    },
    { documentationEnabled: true },
  );
});


test("PATCH /auth/me trims supplied parts, preserves omitted parts and returns compatible GET projection", async () => {
  await withTestApp(async ({ app, accessTokens, repository }) => {
    const user = await repository.createPasswordUser("profile@example.test", "unchanged-hash");
    const headers = { authorization: `Bearer ${await accessTokens.issue(user.id)}` };
    for (const [payload, expected] of [
      [{ firstName: "  Ada  " }, { firstName: "Ada", lastName: null, name: "Ada" }],
      [{ lastName: "  Lovelace " }, { firstName: "Ada", lastName: "Lovelace", name: "Ada Lovelace" }],
      [{ firstName: "😀".repeat(255), lastName: "😀".repeat(255) }, { firstName: "😀".repeat(255), lastName: "😀".repeat(255), name: "😀".repeat(255) + " " + "😀".repeat(255) }],
    ] as const) {
      const response = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.deepEqual(response.json(), { id: user.id, email: user.email, organizations: [], ...expected });
      const get = await app.inject({ method: "GET", url: "/auth/me", headers });
      assert.deepEqual(get.json(), response.json());
      assert.equal(get.headers["cache-control"], "no-store");
      assert.equal(repository.users.get(user.id)?.passwordHash, "unchanged-hash");
    }
  });
});

test("PATCH /auth/me rejects empty, unknown, non-string and invalid Unicode names without echoing personal data", async () => {
  await withTestApp(async ({ app, accessTokens, repository }) => {
    const user = await repository.createPasswordUser("profile@example.test", "hash");
    const headers = { authorization: `Bearer ${await accessTokens.issue(user.id)}` };
    for (const payload of [{}, { firstName: null }, { firstName: 42 }, { firstName: "" }, { lastName: " \t " }, { firstName: "😀".repeat(256) }, { lastName: "SYNTHETIC-PRIVATE\0" }, { firstName: "\ud800" }, { firstName: "valid", userId: randomUUID() }, { email: "SYNTHETIC-PRIVATE@example.test" }]) {
      const response = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload });
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.ok(!response.body.includes("SYNTHETIC-PRIVATE"));
      assert.equal(repository.users.get(user.id)?.firstName, null);
      assert.equal(repository.users.get(user.id)?.lastName, null);
    }
  });
});

test("PATCH /auth/me requires an active authenticated actor and never edits another user", async () => {
  await withTestApp(async ({ app, accessTokens, repository }) => {
    const user = await repository.createPasswordUser("profile@example.test", "hash");
    const other = await repository.createPasswordUser("other@example.test", "hash");
    const headers = { authorization: `Bearer ${await accessTokens.issue(user.id)}` };
    for (const authHeaders of [{}, { authorization: "Bearer invalid" }]) {
      const response = await app.inject({ method: "PATCH", url: "/auth/me", headers: authHeaders, payload: { firstName: "Ada" } });
      assert.equal(response.statusCode, 401);
      assert.equal(response.headers["cache-control"], "no-store");
    }
    const success = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { firstName: "Ada" } });
    assert.equal(success.statusCode, 200);
    assert.equal(repository.users.get(other.id)?.firstName, null);
    repository.users.get(user.id)!.anonymizedAt = new Date();
    const erased = await app.inject({ method: "PATCH", url: "/auth/me", headers, payload: { firstName: "Restored" } });
    assert.equal(erased.statusCode, 401);
    assert.equal(repository.users.get(user.id)?.firstName, "Ada");
  });
});
