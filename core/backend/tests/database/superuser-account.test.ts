import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import {
  createDatabaseClient,
  type DatabaseClient,
} from "../../src/database/prisma";
import {
  createPasswordService,
  type PasswordService,
} from "../../src/modules/auth/password";
import {
  createSuperuserAccount,
  resetSuperuserPassword,
  SuperuserInputError,
} from "../../src/modules/auth/superuser-account";

// The commands print only SuperuserInputError's text, so a refusal thrown as
// any other error would reach the operator as "unexpected failure".
function refusal(message: RegExp) {
  return (error: unknown) => error instanceof SuperuserInputError && message.test(error.message);
}

const databaseUrl = process.env.TEST_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("TEST_DATABASE_URL is required for database tests");
}

const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));

if (!databaseName.endsWith("_test")) {
  throw new Error("Database tests require a database name ending in _test");
}

let database: DatabaseClient;
let passwords: PasswordService;
const createdIds: string[] = [];

before(async () => {
  database = createDatabaseClient(databaseUrl);
  passwords = await createPasswordService();
});

after(async () => {
  await database.prisma.user.deleteMany({ where: { id: { in: createdIds } } });
  await database.disconnect();
});

function newInput(): { id: string; email: string; password: string } {
  const id = randomUUID();
  createdIds.push(id);
  return { id, email: ` Superuser-${id}@Example.com `, password: "dev-password" };
}

test("creates the account with the given id, the canonical email and a hash of the password", async () => {
  const input = newInput();

  assert.equal(await createSuperuserAccount(database.prisma, passwords, input), "created");

  const user = await database.prisma.user.findUniqueOrThrow({ where: { id: input.id } });
  assert.equal(user.email, `superuser-${input.id}@example.com`);
  assert.notEqual(user.passwordHash, input.password);
  assert.equal(await passwords.verify(user.passwordHash ?? "", input.password), true);
});

test("a second run leaves the existing account exactly as it was", async () => {
  const input = newInput();
  await createSuperuserAccount(database.prisma, passwords, input);
  const first = await database.prisma.user.findUniqueOrThrow({ where: { id: input.id } });

  const result = await createSuperuserAccount(database.prisma, passwords, {
    ...input,
    password: "another-password",
  });

  assert.equal(result, "exists");
  assert.deepEqual(
    await database.prisma.user.findUniqueOrThrow({ where: { id: input.id } }),
    first,
  );
});

test("an email held by another account fails and creates nothing", async () => {
  const owner = newInput();
  await createSuperuserAccount(database.prisma, passwords, owner);
  const input = { ...newInput(), email: owner.email };

  await assert.rejects(
    createSuperuserAccount(database.prisma, passwords, input),
    refusal(/belongs to account/),
  );
  assert.equal(await database.prisma.user.findUnique({ where: { id: input.id } }), null);
});

test("an empty or short password, an empty or invalid email, or an id that is not a lowercase UUID fails and creates nothing", async () => {
  const cases = [
    { input: { ...newInput(), password: "" }, message: /password is empty/ },
    { input: { ...newInput(), password: "short" }, message: /8 to 128 characters/ },
    { input: { ...newInput(), email: "  " }, message: /email is empty/ },
    { input: { ...newInput(), email: "admin@agora" }, message: /not an address sign-in accepts/ },
    { input: { ...newInput(), email: `${"a".repeat(250)}@x.org` }, message: /not an address sign-in accepts/ },
    { input: { ...newInput(), id: "not-a-uuid" }, message: /must be a UUID/ },
    { input: { ...newInput(), id: "" }, message: /must be a UUID/ },
    { input: { ...newInput(), id: randomUUID().toUpperCase() }, message: /in lowercase/ },
  ];
  const countBefore = await database.prisma.user.count();

  for (const { input, message } of cases) {
    await assert.rejects(createSuperuserAccount(database.prisma, passwords, input), refusal(message));
  }
  assert.equal(await database.prisma.user.count(), countBefore);
});

test("runs at the same time create one account; the others report it as existing", async () => {
  const input = newInput();
  const results = await Promise.all(
    [1, 2, 3].map((n) =>
      createSuperuserAccount(database.prisma, passwords, { ...input, password: `concurrent-pass-${n}` }),
    ),
  );

  assert.deepEqual([...results].sort(), ["created", "exists", "exists"]);
  assert.equal(await database.prisma.user.count({ where: { id: input.id } }), 1);
});

test("a deleted account is reported as erased, not as existing", async () => {
  const input = newInput();
  await createSuperuserAccount(database.prisma, passwords, input);
  await database.prisma.user.update({
    where: { id: input.id },
    data: { email: null, passwordHash: null, anonymizedAt: new Date() },
  });

  assert.equal(await createSuperuserAccount(database.prisma, passwords, input), "erased");
});

test("the dev reset replaces a password that does not match, and leaves a matching one alone", async () => {
  const input = newInput();
  await createSuperuserAccount(database.prisma, passwords, input);

  assert.equal(
    await resetSuperuserPassword(database.prisma, passwords, input.id, "new-dev-password"),
    "reset",
  );
  const afterReset = await database.prisma.user.findUniqueOrThrow({ where: { id: input.id } });
  assert.equal(await passwords.verify(afterReset.passwordHash ?? "", "new-dev-password"), true);
  assert.equal(await passwords.verify(afterReset.passwordHash ?? "", input.password), false);

  assert.equal(
    await resetSuperuserPassword(database.prisma, passwords, input.id, "new-dev-password"),
    "unchanged",
  );
  assert.deepEqual(
    await database.prisma.user.findUniqueOrThrow({ where: { id: input.id } }),
    afterReset,
  );
});
