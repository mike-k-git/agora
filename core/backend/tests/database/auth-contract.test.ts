import assert from "node:assert/strict";
import { test } from "node:test";

import { ApplicationError } from "../../src/errors/application-error";
import { createDatabaseClient } from "../../src/database/prisma";
import { createAccessTokenService } from "../../src/modules/auth/access-token";
import { createPasswordService } from "../../src/modules/auth/password";
import {
  createAuthRepository,
  type AuthRepository,
} from "../../src/modules/auth/repository";
import { createAuthService } from "../../src/modules/auth/service";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

test("concurrent canonical registrations create one user and return one conflict", async () => {
  const database = createDatabaseClient(databaseUrl);
  const repository = createAuthRepository(database.prisma);
  const uniquePart = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const email = `auth-race-${uniquePart}@example.com`;

  try {
    let lookupCount = 0;
    let releaseLookups: () => void = () => {};
    const bothLookupsCompleted = new Promise<void>((resolve) => {
      releaseLookups = resolve;
    });
    const racingRepository: AuthRepository = {
      ...repository,
      async findCredentialsByEmail(canonicalEmail) {
        const user = await repository.findCredentialsByEmail(canonicalEmail);
        lookupCount += 1;

        if (lookupCount === 2) {
          releaseLookups();
        }

        await bothLookupsCompleted;
        return user;
      },
    };
    const auth = createAuthService({
      repository: racingRepository,
      passwords: await createPasswordService(),
      accessTokens: createAccessTokenService(Buffer.alloc(32, 19)),
    });
    const results = await Promise.allSettled([
      auth.register(` ${email.toUpperCase()} `, "password-123"),
      auth.register(email, "password-456"),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].status, "rejected");

    if (!(rejected[0].reason instanceof ApplicationError)) {
      throw rejected[0].reason;
    }

    assert.equal(rejected[0].reason.statusCode, 409);

    const users = await database.prisma.user.findMany({
      where: { email },
      select: {
        createdAt: true,
        email: true,
        passwordHash: true,
        updatedAt: true,
        _count: {
          select: {
            memberships: true,
            organizationAdmins: true,
            refreshTokens: true,
          },
        },
      },
    });
    assert.equal(users.length, 1);
    assert.equal(users[0].createdAt instanceof Date, true);
    assert.equal(users[0].email, email);
    assert.match(users[0].passwordHash ?? "", /^\$argon2id\$v=19\$/u);
    assert.equal(users[0].updatedAt instanceof Date, true);
    assert.equal(users[0]._count.memberships, 0);
    assert.equal(users[0]._count.organizationAdmins, 0);
    assert.equal(users[0]._count.refreshTokens, 0);
  } finally {
    await database.prisma.user.deleteMany({ where: { email } });
    await database.disconnect();
  }
});
