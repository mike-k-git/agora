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
  type CredentialUser,
  type PublicUser,
} from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";

interface StoredUser {
  id: string;
  email: string | null;
  passwordHash: string | null;
}

class MemoryAuthRepository implements AuthRepository {
  readonly users = new Map<string, StoredUser>();

  async createPasswordUser(
    email: string,
    passwordHash: string,
  ): Promise<PublicUser> {
    if ([...this.users.values()].some((user) => user.email === email)) {
      throw new EmailAlreadyExistsError();
    }

    const user = { id: randomUUID(), email, passwordHash };
    this.users.set(user.id, user);
    return { id: user.id, email: user.email };
  }

  async findCredentialsByEmail(email: string): Promise<CredentialUser | null> {
    const user = [...this.users.values()].find(
      (candidate) => candidate.email === email,
    );
    return user === undefined
      ? null
      : { id: user.id, passwordHash: user.passwordHash };
  }

  async findPublicUserById(userId: string): Promise<PublicUser | null> {
    const user = this.users.get(userId);
    return user === undefined ? null : { id: user.id, email: user.email };
  }

  add(user: StoredUser): void {
    this.users.set(user.id, user);
  }

  anonymize(userId: string): void {
    const user = this.users.get(userId);

    if (user === undefined) {
      throw new Error("Cannot anonymize a missing test user");
    }

    this.users.set(userId, { ...user, email: null, passwordHash: null });
  }

  delete(userId: string): void {
    this.users.delete(userId);
  }
}

interface TestContext {
  app: FastifyInstance;
  accessTokens: AccessTokenService;
  repository: MemoryAuthRepository;
}

interface TestAppOptions {
  documentationEnabled?: boolean;
  logger?: FastifyServerOptions["logger"];
}

let passwords: PasswordService;

before(async () => {
  passwords = await createPasswordService();
});

async function withTestApp(
  callback: (context: TestContext) => Promise<void>,
  options: TestAppOptions = {},
): Promise<void> {
  const repository = new MemoryAuthRepository();
  const accessTokens = createAccessTokenService(Buffer.alloc(32, 17));
  const auth = createAuthService({ repository, passwords, accessTokens });
  const app = buildApp({
    auth,
    database: { async ping(): Promise<void> {} },
    documentationEnabled: options.documentationEnabled ?? false,
    logger: options.logger ?? false,
  });
  await app.ready();

  try {
    await callback({ app, accessTokens, repository });
  } finally {
    await app.close();
  }
}

test("registration canonicalizes email, returns no token, and rejects duplicates", async () => {
  await withTestApp(async ({ app }) => {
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
  });
});

test("registration validates email, password length, and unknown fields", async () => {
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

test("login returns a no-store bearer token with only the frozen claims", async () => {
  await withTestApp(async ({ app }) => {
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
      tokenType: string;
      expiresIn: number;
    }>();
    const header = decodeProtectedHeader(body.accessToken);
    const payload = decodeJwt(body.accessToken);

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(body.tokenType, "Bearer");
    assert.equal(body.expiresIn, ACCESS_TOKEN_TTL_SECONDS);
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
    assert.deepEqual(meResponse.json(), registeredUser);
  });
});

test("credential failures share one response for unknown, wrong, and null hashes", async () => {
  await withTestApp(async ({ app, repository }) => {
    await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "known@example.com", password: "correct-password" },
    });
    repository.add({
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
    assert.deepEqual(invalidToken.json(), { detail: "Not authenticated." });

    const userId = randomUUID();
    repository.add({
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

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { detail: "Not authenticated." });
    assert.equal(
      response.headers["www-authenticate"],
      'Bearer realm="agora-core", error="invalid_token"',
    );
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
  let issuedToken = "";

  await withTestApp(
    async ({ app }) => {
      await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email: "logs@example.com", password: rawPassword },
      });
      const loginResponse = await app.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: "logs@example.com", password: rawPassword },
      });
      issuedToken = loginResponse.json<{ accessToken: string }>().accessToken;
      await app.inject({
        method: "GET",
        url: "/auth/me",
        headers: { authorization: `Bearer ${issuedToken}` },
      });
    },
    { logger: { level: "info", stream } },
  );

  const logs = logChunks.join("");
  assert.equal(logs.includes(rawPassword), false);
  assert.notEqual(issuedToken, "");
  assert.equal(logs.includes(issuedToken), false);
});

test("OpenAPI documents public auth routes and bearer protection for me", async () => {
  await withTestApp(
    async ({ app }) => {
      const schema = app.swagger();

      if (!("openapi" in schema)) {
        assert.fail("Expected an OpenAPI 3 document");
      }

      assert.ok(schema.paths?.["/auth/register"]?.post);
      assert.ok(schema.paths?.["/auth/login"]?.post);
      assert.deepEqual(schema.paths?.["/auth/me"]?.get?.security, [
        { CoreAccessToken: [] },
      ]);
      assert.equal(
        schema.paths?.["/auth/register"]?.post?.security,
        undefined,
      );
      assert.deepEqual(schema.components?.securitySchemes?.CoreAccessToken, {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Core HS256 access token.",
      });
    },
    { documentationEnabled: true },
  );
});
