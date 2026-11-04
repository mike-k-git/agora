import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";

import {
  decodeJwt,
  decodeProtectedHeader,
  generateKeyPair,
  SignJWT,
} from "jose";

import { ApplicationError } from "../../src/errors/application-error";
import { parseEnvironment } from "../../src/config/environment";
import {
  Prisma,
  type PrismaClient,
} from "../../src/generated/prisma/client";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  createAccessTokenService,
  InvalidAccessTokenError,
} from "../../src/modules/auth/access-token";
import {
  createPasswordService,
  type PasswordService,
} from "../../src/modules/auth/password";
import {
  createRefreshCredentialService,
  isRefreshCredential,
} from "../../src/modules/auth/refresh-credential";
import {
  createAuthRepository,
  EmailAlreadyExistsError,
  type AuthRepository,
  type CreateRefreshSessionInput,
} from "../../src/modules/auth/repository";
import {
  createAuthService,
  REFRESH_FAMILY_TTL_SECONDS,
} from "../../src/modules/auth/service";
import {
  isUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
} from "../../src/modules/auth/user-lifecycle";

const developmentSecret =
  "EzCXptP8M7Mw+Ae8pXXy4hpxsWsYmguKjhNOq6ELKkg=";

test("environment requires a strong base64 Core access-token secret", () => {
  const decodedSecret = createHash("sha256").update("test secret").digest();
  const encodedSecret = decodedSecret.toString("base64");
  const environment = parseEnvironment({
    NODE_ENV: "test",
    CORE_DATABASE_URL: "postgresql://agora:password@localhost:5432/agora_test",
    CORE_ACCESS_TOKEN_SECRET: encodedSecret,
  });

  assert.equal(environment.DATABASE_URL.endsWith("/agora_test"), true);
  assert.deepEqual(environment.CORE_ACCESS_TOKEN_SECRET, decodedSecret);

  const strongPrintableSecret = Buffer.from(
    "cc087239eb93e3081173a77d0b79526fed408d08539c0adb3d9df41e6511893b",
  );
  const productionEnvironment = parseEnvironment({
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://localhost/agora",
    CORE_ACCESS_TOKEN_SECRET: strongPrintableSecret.toString("base64"),
    PUBLIC_APP_ORIGIN: "https://agora.example",
  });
  assert.deepEqual(
    productionEnvironment.CORE_ACCESS_TOKEN_SECRET,
    strongPrintableSecret,
  );

  for (const secret of [
    undefined,
    "not base64!",
    Buffer.alloc(31).toString("base64"),
    Buffer.alloc(32).toString("base64"),
    Buffer.from("0123456789abcdef0123456789abcdef").toString("base64"),
    Buffer.from(Array.from({ length: 32 }, (_, index) => index)).toString(
      "base64",
    ),
    Buffer.from("replace-me-with-a-random-secret-value").toString("base64"),
  ]) {
    assert.throws(
      () =>
        parseEnvironment({
          NODE_ENV: "test",
          DATABASE_URL: "postgresql://localhost/agora_test",
          CORE_ACCESS_TOKEN_SECRET: secret,
        }),
      /CORE_ACCESS_TOKEN_SECRET/u,
    );
  }

  assert.throws(
    () =>
      parseEnvironment({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://localhost/agora",
        CORE_ACCESS_TOKEN_SECRET: developmentSecret,
      }),
    /development-only value/u,
  );
});

test("environment accepts a generated Core access-token secret", () => {
  const generatedSecret = randomBytes(32);
  const environment = parseEnvironment({
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://localhost/agora",
    CORE_ACCESS_TOKEN_SECRET: generatedSecret.toString("base64"),
    PUBLIC_APP_ORIGIN: "https://agora.example",
  });

  assert.deepEqual(environment.CORE_ACCESS_TOKEN_SECRET, generatedSecret);
});

test("environment bounds lifecycle timeouts below the database query timeout", () => {
  const baseEnvironment = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://localhost/agora_test",
    CORE_ACCESS_TOKEN_SECRET: randomBytes(32).toString("base64"),
  };
  const defaults = parseEnvironment(baseEnvironment);
  assert.equal(defaults.CORE_LIFECYCLE_LOCK_TIMEOUT_MS, 3_000);
  assert.equal(defaults.CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS, 4_000);

  const lowered = parseEnvironment({
    ...baseEnvironment,
    CORE_LIFECYCLE_LOCK_TIMEOUT_MS: "1000",
    CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS: "2000",
  });
  assert.equal(lowered.CORE_LIFECYCLE_LOCK_TIMEOUT_MS, 1_000);
  assert.equal(lowered.CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS, 2_000);

  for (const overrides of [
    { CORE_LIFECYCLE_LOCK_TIMEOUT_MS: "0" },
    { CORE_LIFECYCLE_LOCK_TIMEOUT_MS: "3001" },
    { CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS: "4001" },
    {
      CORE_LIFECYCLE_LOCK_TIMEOUT_MS: "2000",
      CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS: "2000",
    },
  ]) {
    assert.throws(
      () => parseEnvironment({ ...baseEnvironment, ...overrides }),
      /LIFECYCLE/u,
    );
  }
});

test("environment requires erasure delivery transport settings when enabled", () => {
  const baseEnvironment = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://agora:password@localhost:5432/agora_test",
    CORE_ACCESS_TOKEN_SECRET: randomBytes(32).toString("base64"),
    ERASURE_DELIVERY_ENABLED: "true",
  };

  assert.throws(
    () => parseEnvironment(baseEnvironment),
    /VMS_URL|VMS_ERASURE_PRIVATE_KEY_BASE64/u,
  );

  assert.throws(
    () =>
      parseEnvironment({
        ...baseEnvironment,
        VMS_URL: "http://vms:8000",
        VMS_SERVICE_PRIVATE_KEY_BASE64: "c2VydmljZS1rZXk=",
        VMS_ERASURE_PRIVATE_KEY_BASE64: "ZXJhc3VyZS1rZXk=",
        ERASURE_DELIVERY_REQUEST_TIMEOUT_MS: "5000",
        ERASURE_DELIVERY_LEASE_SECONDS: "4",
      }),
    /ERASURE_DELIVERY_LEASE_SECONDS/u,
  );
  assert.throws(() => parseEnvironment({
    ...baseEnvironment,
    VMS_URL: "http://vms:8000",
    VMS_SERVICE_PRIVATE_KEY_BASE64: "c2VydmljZS1rZXk=",
  }), /VMS_ERASURE_PRIVATE_KEY_BASE64/u, "the service key is never an erasure fallback");
  const defaults = parseEnvironment({
    ...baseEnvironment,
    VMS_URL: "http://vms:8000",
    VMS_ERASURE_PRIVATE_KEY_BASE64: "ZXJhc3VyZS1rZXk=",
  });
  assert.equal(defaults.ERASURE_DELIVERY_REQUEST_TIMEOUT_MS, 15_000);
  assert.equal(defaults.ERASURE_DELIVERY_LEASE_SECONDS, 120);
  for (const leaseSeconds of [15, 85]) {
    assert.throws(() => parseEnvironment({
      ...baseEnvironment,
      VMS_URL: "http://vms:8000",
      VMS_ERASURE_PRIVATE_KEY_BASE64: "ZXJhc3VyZS1rZXk=",
      ERASURE_DELIVERY_LEASE_SECONDS: String(leaseSeconds),
    }), /ERASURE_DELIVERY_LEASE_SECONDS/u);
  }
  assert.equal(parseEnvironment({
    ...baseEnvironment, ERASURE_DELIVERY_ENABLED: "false",
    ERASURE_DELIVERY_REQUEST_TIMEOUT_MS: "5000", ERASURE_DELIVERY_LEASE_SECONDS: "60",
  }).ERASURE_DELIVERY_ENABLED, false, "disabled legacy Compose settings remain startup-compatible");
});

test("lifecycle transactions keep server timeouts authoritative", () => {
  assert.deepEqual(USER_LIFECYCLE_TRANSACTION_OPTIONS, {
    isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWait: 5_000,
    timeout: 60_000,
  });

  const expiredTransaction = new Prisma.PrismaClientKnownRequestError(
    "Transaction API error: Transaction already closed: expired transaction",
    {
      code: "P2028",
      clientVersion: "7.8.0",
      meta: { operation: "query", timeout: 5_000, timeTaken: 5_001 },
    },
  );
  const startTimeout = new Prisma.PrismaClientKnownRequestError(
    "Unable to start a transaction in the given time.",
    {
      code: "P2028",
      clientVersion: "7.8.0",
      meta: {},
    },
  );
  const unrelatedTransactionError = new Prisma.PrismaClientKnownRequestError(
    "Transaction failed",
    {
      code: "P2028",
      clientVersion: "7.8.0",
      meta: { error: "Transaction could not be found" },
    },
  );

  assert.equal(isUserLifecycleTimeout(expiredTransaction), true);
  assert.equal(isUserLifecycleTimeout(startTimeout), true);
  assert.equal(isUserLifecycleTimeout(unrelatedTransactionError), false);
});

test("refresh credentials use canonical base64url and a frozen domain-separated hash", () => {
  let requestedBytes = 0;
  const refreshCredentials = createRefreshCredentialService((size) => {
    requestedBytes = size;
    return Buffer.alloc(size, 7);
  });
  const issued = refreshCredentials.generate();

  assert.equal(requestedBytes, 32);
  assert.equal(
    issued.token,
    "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc",
  );
  assert.equal(issued.token.length, 43);
  assert.equal(isRefreshCredential(issued.token), true);
  assert.equal(
    issued.tokenHash,
    "b76ac3be2fef99e05fa1a190503d923df13902309e973642a9ba5b7dbe43059a",
  );
  assert.equal(refreshCredentials.hash(issued.token), issued.tokenHash);

  const noncanonical = `${issued.token.slice(0, -1)}d`;
  assert.deepEqual(
    Buffer.from(noncanonical, "base64url"),
    Buffer.from(issued.token, "base64url"),
  );
  assert.equal(isRefreshCredential(noncanonical), false);
  assert.equal(refreshCredentials.hash(noncanonical), null);
  assert.equal(refreshCredentials.hash(`${issued.token}=`), null);
  assert.equal(refreshCredentials.hash(` ${issued.token}`), null);
  assert.throws(
    () => createRefreshCredentialService(() => Buffer.alloc(31)).generate(),
    /must return 32 bytes/u,
  );
});

test("password hashes use the pinned Argon2id profile and random salts", async () => {
  const passwords = await createPasswordService();
  const firstHash = await passwords.hash("correct horse battery staple");
  const secondHash = await passwords.hash("correct horse battery staple");
  const hashParts = firstHash.split("$");

  assert.match(firstHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/u);
  assert.equal(Buffer.from(hashParts[4], "base64").byteLength, 16);
  assert.equal(Buffer.from(hashParts[5], "base64").byteLength, 32);
  assert.notEqual(firstHash, secondHash);
  assert.equal(
    await passwords.verify(firstHash, "correct horse battery staple"),
    true,
  );
  assert.equal(await passwords.verify(firstHash, "wrong password"), false);
  assert.equal(await passwords.verify("not-a-password-hash", "password"), false);
  await assert.rejects(
    passwords.hash(`password-${"\ud800"}`),
    /well-formed Unicode/u,
  );
  await assert.rejects(
    passwords.verify(firstHash, `password-${"\ud801"}`),
    /well-formed Unicode/u,
  );
});

test("access tokens contain only the frozen claims and verify with strict policy", async () => {
  const secret = Buffer.alloc(32, 11);
  const issuedAt = new Date("2026-08-01T12:00:00.000Z");
  const userId = "0f76483d-3f66-42f1-b6e9-18f0eea04d26";
  let currentDate = issuedAt;
  const accessTokens = createAccessTokenService(secret, () => currentDate);
  const token = await accessTokens.issue(userId);
  const protectedHeader = decodeProtectedHeader(token);
  const payload = decodeJwt(token);

  assert.deepEqual(protectedHeader, { alg: "HS256", typ: "at+jwt" });
  assert.deepEqual(Object.keys(payload).sort(), [
    "aud",
    "exp",
    "iat",
    "iss",
    "sub",
  ]);
  assert.equal(payload.iss, "agora-core");
  assert.equal(payload.aud, "agora-core-api");
  assert.equal(payload.sub, userId);
  assert.equal(payload.exp! - payload.iat!, ACCESS_TOKEN_TTL_SECONDS);
  assert.equal(await accessTokens.verify(token), userId);

  currentDate = new Date(
    issuedAt.getTime() + (ACCESS_TOKEN_TTL_SECONDS + 29) * 1_000,
  );
  assert.equal(await accessTokens.verify(token), userId);

  currentDate = new Date(
    issuedAt.getTime() + (ACCESS_TOKEN_TTL_SECONDS + 30) * 1_000,
  );
  await assert.rejects(
    accessTokens.verify(token),
    (error) => error instanceof InvalidAccessTokenError,
  );
});

test("access-token verification rejects altered algorithms, headers, claims, and keys", async () => {
  const secret = Buffer.alloc(32, 13);
  const wrongSecret = Buffer.alloc(32, 14);
  const issuedAt = Math.floor(
    new Date("2026-08-01T12:00:00.000Z").getTime() / 1_000,
  );
  const currentDate = new Date(issuedAt * 1_000);
  const accessTokens = createAccessTokenService(secret, () => currentDate);
  const { privateKey: vmsPrivateKey } = await generateKeyPair("ES256");
  const claims = {
    iss: "agora-core",
    aud: "agora-core-api",
    sub: "0f76483d-3f66-42f1-b6e9-18f0eea04d26",
    iat: issuedAt,
    exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
  };

  const invalidTokens = await Promise.all([
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS384", typ: "at+jwt" })
      .sign(secret),
    new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", typ: "at+jwt" })
      .sign(vmsPrivateKey),
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .sign(secret),
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "AT+JWT" })
      .sign(secret),
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "application/at+jwt" })
      .sign(secret),
    new SignJWT({ ...claims, iss: "another-service" })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT({ ...claims, aud: "another-api" })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT({ ...claims, sub: "not-a-uuid" })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT({ ...claims, role: "admin" })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT({ ...claims, aud: ["agora-core-api"] })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT({ ...claims, exp: claims.exp + 1 })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT({
      ...claims,
      iat: claims.iat + 0.5,
      exp: claims.exp + 0.5,
    })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT(claims)
      .setProtectedHeader({
        alg: "HS256",
        typ: "at+jwt",
        kid: "unexpected-key-id",
      })
      .sign(secret),
    new SignJWT({
      iss: claims.iss,
      aud: claims.aud,
      sub: claims.sub,
      exp: claims.exp,
    })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret),
    new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(wrongSecret),
  ]);

  for (const token of invalidTokens) {
    await assert.rejects(
      accessTokens.verify(token),
      (error) => error instanceof InvalidAccessTokenError,
    );
  }
});

test("access-token verification applies clock tolerance to future issued-at claims", async () => {
  const secret = Buffer.alloc(32, 16);
  const currentTime = Math.floor(
    new Date("2026-08-01T12:00:00.000Z").getTime() / 1_000,
  );
  const accessTokens = createAccessTokenService(
    secret,
    () => new Date(currentTime * 1_000),
  );

  async function issueFutureToken(offsetSeconds: number): Promise<string> {
    const issuedAt = currentTime + offsetSeconds;
    return new SignJWT({
      iss: "agora-core",
      aud: "agora-core-api",
      sub: "0f76483d-3f66-42f1-b6e9-18f0eea04d26",
      iat: issuedAt,
      exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
    })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(secret);
  }

  assert.equal(
    await accessTokens.verify(await issueFutureToken(30)),
    "0f76483d-3f66-42f1-b6e9-18f0eea04d26",
  );
  await assert.rejects(
    accessTokens.verify(await issueFutureToken(31)),
    (error) => error instanceof InvalidAccessTokenError,
  );
});

test("access-token service rejects secrets shorter than 32 bytes", () => {
  assert.throws(
    () => createAccessTokenService(Buffer.alloc(31)),
    /at least 32 bytes/u,
  );
});

test("login persists only the refresh digest before issuing the access token", async () => {
  const now = new Date("2026-08-03T12:00:00.000Z");
  const userId = "0f76483d-3f66-42f1-b6e9-18f0eea04d26";
  const rowId = "5ffcab9d-8f3f-441f-9073-b9a46c81dbe4";
  const familyId = "e0519961-a812-4242-aa81-0c014b61f73f";
  const ids = [rowId, familyId];
  const events: string[] = [];
  let persisted: CreateRefreshSessionInput | undefined;
  const repository: AuthRepository = {
    async updateNameParts() { throw new Error("Not used by this test"); },
    async eraseAccount() {
      throw new Error("Not used by this test");
    },
    async findAccountErasureCredentials() {
      throw new Error("Not used by this test");
    },
    async createPasswordUser() {
      throw new Error("Not used by this test");
    },
    async createRefreshSession(input) {
      events.push("session-persisted");
      persisted = input;
      return "created";
    },
    async findCredentialsByEmail() {
      return { id: userId, passwordHash: "$argon2id$stored-hash" };
    },
    async findPublicUserById() {
      return null;
    },
    async findUserOrganizationAccess() {
      throw new Error("Not used by this test");
    },
    async rotateRefreshSession() {
      throw new Error("Not used by this test");
    },
    async revokeRefreshFamily() {
      throw new Error("Not used by this test");
    },
    async deleteExpiredRefreshFamilies() {
      throw new Error("Not used by this test");
    },
  };
  const refreshCredentials = createRefreshCredentialService((size) =>
    Buffer.alloc(size, 31),
  );
  const auth = createAuthService({
    repository,
    passwords: {
      async hash() {
        throw new Error("Not used by this test");
      },
      async verify() {
        return true;
      },
      async verifyDummy() {
        throw new Error("Not used by this test");
      },
    },
    accessTokens: {
      async issue() {
        events.push("access-issued");
        return "access-token";
      },
      async verify() {
        throw new Error("Not used by this test");
      },
    },
    refreshCredentials,
    createId() {
      const id = ids.shift();

      if (id === undefined) {
        throw new Error("Unexpected UUID request");
      }

      return id;
    },
    now: () => now,
  });
  const result = await auth.login("USER@example.com", "password-123");

  assert.deepEqual(events, ["session-persisted", "access-issued"]);
  assert.ok(persisted);
  assert.deepEqual(persisted, {
    id: rowId,
    userId,
    familyId,
    tokenHash: refreshCredentials.hash(result.refreshToken),
    createdAt: now,
    expiresAt: new Date(now.getTime() + REFRESH_FAMILY_TTL_SECONDS * 1_000),
  });
  assert.notEqual(persisted.tokenHash, result.refreshToken);
  assert.equal(result.accessToken, "access-token");
  assert.equal(
    result.refreshExpiresAt.getTime(),
    now.getTime() + REFRESH_FAMILY_TTL_SECONDS * 1_000,
  );
});

test("login fails generically when the account is invalidated before session creation", async () => {
  let accessIssueCount = 0;
  const repository: AuthRepository = {
    async updateNameParts() { throw new Error("Not used by this test"); },
    async eraseAccount() {
      throw new Error("Not used by this test");
    },
    async findAccountErasureCredentials() {
      throw new Error("Not used by this test");
    },
    async createPasswordUser() {
      throw new Error("Not used by this test");
    },
    async createRefreshSession() {
      return "invalid-user";
    },
    async findCredentialsByEmail() {
      return {
        id: "0f76483d-3f66-42f1-b6e9-18f0eea04d26",
        passwordHash: "$argon2id$stored-hash",
      };
    },
    async findPublicUserById() {
      return null;
    },
    async findUserOrganizationAccess() {
      throw new Error("Not used by this test");
    },
    async rotateRefreshSession() {
      throw new Error("Not used by this test");
    },
    async revokeRefreshFamily() {
      throw new Error("Not used by this test");
    },
    async deleteExpiredRefreshFamilies() {
      throw new Error("Not used by this test");
    },
  };
  const auth = createAuthService({
    repository,
    passwords: {
      async hash() {
        throw new Error("Not used by this test");
      },
      async verify() {
        return true;
      },
      async verifyDummy() {
        throw new Error("Not used by this test");
      },
    },
    accessTokens: {
      async issue() {
        accessIssueCount += 1;
        return "access-token";
      },
      async verify() {
        throw new Error("Not used by this test");
      },
    },
    refreshCredentials: createRefreshCredentialService(),
  });

  await assert.rejects(
    auth.login("user@example.com", "password-123"),
    (error) =>
      error instanceof ApplicationError &&
      error.statusCode === 401 &&
      error.message === "Email or password is incorrect.",
  );
  assert.equal(accessIssueCount, 0);
});

test("login performs one real or dummy password verification", async () => {
  let credentialUser: { id: string; passwordHash: string | null } | null = null;
  let dummyVerificationCount = 0;
  let passwordVerificationCount = 0;
  const repository: AuthRepository = {
    async updateNameParts() { throw new Error("Not used by this test"); },
    async eraseAccount() {
      throw new Error("Not used by this test");
    },
    async findAccountErasureCredentials() {
      throw new Error("Not used by this test");
    },
    async createPasswordUser() {
      throw new Error("Not used by this test");
    },
    async createRefreshSession() {
      throw new Error("Not used by this test");
    },
    async findCredentialsByEmail() {
      return credentialUser;
    },
    async findPublicUserById() {
      return null;
    },
    async findUserOrganizationAccess() {
      throw new Error("Not used by this test");
    },
    async rotateRefreshSession() {
      throw new Error("Not used by this test");
    },
    async revokeRefreshFamily() {
      throw new Error("Not used by this test");
    },
    async deleteExpiredRefreshFamilies() {
      throw new Error("Not used by this test");
    },
  };
  const passwords: PasswordService = {
    async hash() {
      throw new Error("Not used by this test");
    },
    async verify() {
      passwordVerificationCount += 1;
      return false;
    },
    async verifyDummy() {
      dummyVerificationCount += 1;
    },
  };
  const auth = createAuthService({
    repository,
    passwords,
    accessTokens: createAccessTokenService(Buffer.alloc(32, 15)),
    refreshCredentials: createRefreshCredentialService(),
  });

  for (const user of [
    null,
    { id: "0f76483d-3f66-42f1-b6e9-18f0eea04d26", passwordHash: null },
  ]) {
    credentialUser = user;
    await assert.rejects(
      auth.login("USER@example.com", "password"),
      (error) =>
        error instanceof ApplicationError &&
        error.statusCode === 401 &&
        error.message === "Email or password is incorrect.",
    );
  }

  credentialUser = {
    id: "0f76483d-3f66-42f1-b6e9-18f0eea04d26",
    passwordHash: "$argon2id$stored-hash",
  };
  await assert.rejects(
    auth.login("USER@example.com", "password"),
    (error) =>
      error instanceof ApplicationError &&
      error.statusCode === 401 &&
      error.message === "Email or password is incorrect.",
  );

  assert.equal(dummyVerificationCount, 2);
  assert.equal(passwordVerificationCount, 1);
});

test("auth repository maps only email-targeted unique violations", async () => {
  function repositoryThatThrows(error: Error): AuthRepository {
    return createAuthRepository({
      user: {
        async create() {
          throw error;
        },
      },
    } as unknown as PrismaClient);
  }

  const idViolation = new Prisma.PrismaClientKnownRequestError(
    "ID conflict",
    {
      code: "P2002",
      clientVersion: "7.8.0",
      meta: { modelName: "User", target: ["id"] },
    },
  );
  const emailViolation = new Prisma.PrismaClientKnownRequestError(
    "Email conflict",
    {
      code: "P2002",
      clientVersion: "7.8.0",
      meta: { modelName: "User", target: ["email"] },
    },
  );

  await assert.rejects(
    repositoryThatThrows(idViolation).createPasswordUser(
      "user@example.com",
      "hash",
    ),
    (error) => error === idViolation,
  );
  await assert.rejects(
    repositoryThatThrows(emailViolation).createPasswordUser(
      "user@example.com",
      "hash",
    ),
    (error) => error instanceof EmailAlreadyExistsError,
  );
});
