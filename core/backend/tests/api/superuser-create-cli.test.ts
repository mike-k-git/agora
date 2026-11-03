import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { Prisma } from "../../src/generated/prisma/client";
import {
  SuperuserInputError,
  type SuperuserAccountInput,
  type SuperuserAccountResult,
} from "../../src/modules/auth/superuser-account";
import { runCreateSuperuserCli } from "../../src/modules/auth/superuser-create-cli";

const id = randomUUID();
const password = "typed-on-the-server-1";

async function cli(
  args: string[],
  options: {
    input?: string;
    bootstrapId?: string;
    superuserIds?: string[];
    nodeEnvironment?: string;
    result?: SuperuserAccountResult;
    error?: Error;
  } = {},
) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const created: SuperuserAccountInput[] = [];
  let reads = 0;
  const exit = await runCreateSuperuserCli(args, {
    readInput: async () => {
      reads++;
      return options.input ?? `admin@example.org\n${password}\n`;
    },
    nodeEnvironment: options.nodeEnvironment ?? "production",
    bootstrapId: options.bootstrapId ?? id,
    superuserIds: options.superuserIds ?? ["11111111-1111-4111-8111-111111111111", id],
    create: async (input) => {
      created.push(input);
      if (options.error) throw options.error;
      return options.result ?? "created";
    },
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
  });
  const output = stdout.join("") + stderr.join("");
  // Whatever happens, the password is never printed.
  assert.ok(!output.includes(password), `password printed: ${output}`);
  return { exit, stdout: stdout.join(""), stderr: stderr.join(""), created, reads };
}

test("creates the account under the bootstrap id from the two stdin lines, password kept exactly", async () => {
  const spaced = "  spaces kept  ";
  const run = await cli([], { input: `admin@example.org\n${spaced}\n` });
  assert.equal(run.exit, 0);
  assert.deepEqual(run.created, [{ id, email: "admin@example.org", password: spaced }]);
  assert.match(run.stdout, /created the superuser account/);
});

test("input without a final newline is accepted", async () => {
  const run = await cli([], { input: `admin@example.org\n${password}` });
  assert.equal(run.exit, 0);
  assert.equal(run.created[0]?.password, password);
});

test("--check runs the checks, reads nothing and creates nothing", async () => {
  const ready = await cli(["--check"]);
  assert.equal(ready.exit, 0);
  assert.equal(ready.reads, 0);
  assert.equal(ready.created.length, 0);
  assert.match(ready.stdout, new RegExp(`ready to create the superuser account ${id}`));

  const refused = await cli(["--check"], { bootstrapId: "" });
  assert.equal(refused.exit, 1);
  assert.equal(refused.created.length, 0);
});

test("a missing bootstrap id, or one Core does not list, fails before anything is read or created", async () => {
  const cases = [
    { options: { bootstrapId: "" }, message: /started without SUPERUSER_BOOTSTRAP_ID/ },
    { options: { superuserIds: ["11111111-1111-4111-8111-111111111111"] }, message: /is not in this core-backend's SUPERUSER_USER_IDS/ },
  ];
  for (const { options, message } of cases) {
    const run = await cli([], options);
    assert.equal(run.exit, 1);
    assert.equal(run.reads, 0);
    assert.equal(run.created.length, 0);
    assert.match(run.stderr, message);
  }
});

test("a core-backend that is not prod fails before anything is created", async () => {
  for (const nodeEnvironment of ["development", "test"]) {
    const run = await cli([], { nodeEnvironment });
    assert.equal(run.exit, 1);
    assert.equal(run.created.length, 0);
    assert.match(run.stderr, new RegExp(`not the prod core-backend \\(NODE_ENV=${nodeEnvironment}\\)`));
  }
});

test("unknown arguments or a wrong number of stdin lines fail before anything is created", async () => {
  for (const args of [[id], ["--check", "extra"], ["--force"]]) {
    const run = await cli(args);
    assert.equal(run.exit, 1);
    assert.equal(run.created.length, 0);
    assert.match(run.stderr, /Usage/);
  }
  for (const input of ["", "admin@example.org\n", `admin@example.org\n${password}\nmore\n`]) {
    const run = await cli([], { input });
    assert.equal(run.exit, 1);
    assert.equal(run.created.length, 0);
    assert.match(run.stderr, /expected two lines/);
  }
});

test("an existing account is left alone and reported, exit 0", async () => {
  const run = await cli([], { result: "exists" });
  assert.equal(run.exit, 0);
  assert.match(run.stdout, /already exists; nothing was changed/);
});

test("a deleted account and a refused input fail with the reason", async () => {
  const erased = await cli([], { result: "erased" });
  assert.equal(erased.exit, 1);
  assert.match(erased.stderr, /was deleted and cannot sign in/);

  const refused = await cli([], { error: new SuperuserInputError("The superuser password must have 8 to 128 characters") });
  assert.equal(refused.exit, 1);
  assert.match(refused.stderr, /8 to 128 characters/);
});

test("any other failure prints a fixed line, never the error's own text", async () => {
  const sentinel = "sentinel-7f3a-stored-value";
  const failures = [
    new Error(`database said ${sentinel}`),
    new Prisma.PrismaClientKnownRequestError(`query failed near ${sentinel}`, { code: "P2010", clientVersion: "test" }),
  ];
  for (const error of failures) {
    const run = await cli([], { error });
    assert.equal(run.exit, 1);
    assert.match(run.stderr, /^create-superuser: unexpected failure; its details are not printed/);
    assert.ok(!run.stderr.includes(sentinel));
  }

  const unreachable = await cli([], {
    error: new Prisma.PrismaClientKnownRequestError(`Can't reach database server ${sentinel}`, { code: "P1001", clientVersion: "test" }),
  });
  assert.equal(unreachable.exit, 1);
  assert.match(unreachable.stderr, /^create-superuser: cannot reach the database/);
  assert.ok(!unreachable.stderr.includes(sentinel));
});
