import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AccountErasureAuthorizationError,
  createAccountErasureService,
} from "../../src/modules/auth/account-erasure";
import type { PasswordService } from "../../src/modules/auth/password";
import type {
  AccountErasureRepository,
  EraseAccountInput,
} from "../../src/modules/auth/repository";

const userId = "0f76483d-3f66-42f1-b6e9-18f0eea04d26";
const eventId = "7a276757-c789-4d66-8a7a-0f824b396afd";
const passwordHash = "$argon2id$stored-hash";
const email = "synthetic@example.test";
const committed = { kind: "erased" as const, recipient: email, erasedAt: new Date("2026-10-28T10:00:00Z") };

test("account erasure verifies a snapshot before starting the transaction", async () => {
  const events: string[] = [];
  let erasedWith: EraseAccountInput | undefined;
  const repository: AccountErasureRepository = {
    async findAccountErasureCredentials(requestedUserId) {
      events.push("snapshot-read");
      assert.equal(requestedUserId, userId);
      return { id: userId, passwordHash, email };
    },
    async eraseAccount(input) {
      events.push("transaction-started");
      erasedWith = input;
      return committed;
    },
  };
  const passwords: PasswordService = {
    async hash() {
      throw new Error("Not used by this test");
    },
    async verify(storedHash, password) {
      events.push("password-verified");
      assert.equal(storedHash, passwordHash);
      assert.equal(password, "password-123");
      return true;
    },
    async verifyDummy() {
      throw new Error("Not used by this test");
    },
  };
  const service = createAccountErasureService({
    repository,
    passwords,
    createId: () => eventId,
  });

  await service.erase(userId, "password-123");

  assert.deepEqual(events, [
    "snapshot-read",
    "password-verified",
    "transaction-started",
  ]);
  assert.deepEqual(erasedWith, { eventId, passwordHash, userId });
});

test("account erasure uses one authorization failure for every credential race", async () => {
  let credentials: Awaited<
    ReturnType<AccountErasureRepository["findAccountErasureCredentials"]>
  > = null;
  let transactionResult: Awaited<
    ReturnType<AccountErasureRepository["eraseAccount"]>
  > = committed;
  let passwordMatches = true;
  let dummyVerificationCount = 0;
  let realVerificationCount = 0;
  let transactionCount = 0;
  const repository: AccountErasureRepository = {
    async findAccountErasureCredentials() {
      return credentials;
    },
    async eraseAccount() {
      transactionCount += 1;
      return transactionResult;
    },
  };
  const service = createAccountErasureService({
    repository,
    passwords: {
      async hash() {
        throw new Error("Not used by this test");
      },
      async verify() {
        realVerificationCount += 1;
        return passwordMatches;
      },
      async verifyDummy() {
        dummyVerificationCount += 1;
      },
    },
  });
  const assertUnauthorized = async (): Promise<void> => {
    await assert.rejects(
      service.erase(userId, "password-123"),
      (error) =>
        error instanceof AccountErasureAuthorizationError &&
        error.statusCode === 401 &&
        error.message === "Account erasure could not be authorized.",
    );
  };

  await assertUnauthorized();
  credentials = { id: userId, passwordHash: null, email };
  await assertUnauthorized();
  credentials = { id: userId, passwordHash, email };
  passwordMatches = false;
  await assertUnauthorized();
  passwordMatches = true;
  transactionResult = "not-authorized";
  await assertUnauthorized();

  assert.equal(dummyVerificationCount, 2);
  assert.equal(realVerificationCount, 2);
  assert.equal(transactionCount, 1);
});

test("account erasure preserves repository failures", async () => {
  const databaseFailure = new Error("database unavailable");
  const repository: AccountErasureRepository = {
    async findAccountErasureCredentials() {
      return { id: userId, passwordHash, email };
    },
    async eraseAccount() {
      throw databaseFailure;
    },
  };
  const service = createAccountErasureService({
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
  });

  await assert.rejects(
    service.erase(userId, "password-123"),
    (error) => error === databaseFailure,
  );
});
