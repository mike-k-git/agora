import type {
  SuperuserAccountInput,
  SuperuserAccountResult,
} from "./superuser-account";

// Prod: `make superuser-create` (infra/superuser/create.sh) runs this inside
// core-backend. The id is this process's SUPERUSER_BOOTSTRAP_ID, as Compose
// read it from .env.prod, so the host never parses the env file. The email and
// the password come on stdin, one per line, so the password is never in argv,
// the environment or a file. --check runs the checks only, before the script
// asks for the password.
export const CREATE_SUPERUSER_USAGE =
  "Usage: create-superuser [--check]   (email and password on stdin, one per line)\n";

interface Dependencies {
  readInput(): Promise<string>;
  // NODE_ENV, SUPERUSER_BOOTSTRAP_ID and SUPERUSER_USER_IDS of this Core process
  nodeEnvironment: string;
  bootstrapId: string;
  superuserIds: readonly string[];
  create(input: SuperuserAccountInput): Promise<SuperuserAccountResult>;
  stdout(text: string): void;
  stderr(text: string): void;
}

export async function runCreateSuperuserCli(
  args: string[],
  dependencies: Dependencies,
): Promise<number> {
  const { stdout, stderr } = dependencies;
  const checkOnly = args.length === 1 && args[0] === "--check";
  if (args.length > 0 && !checkOnly) {
    stderr(CREATE_SUPERUSER_USAGE);
    return 1;
  }
  // Dev and prod share the Compose project name, so with the dev stack up the
  // exec reaches dev's core-backend.
  if (dependencies.nodeEnvironment !== "production") {
    stderr(
      `create-superuser: this is not the prod core-backend (NODE_ENV=${dependencies.nodeEnvironment}). Stop the dev stack with 'make stop', start prod with 'make prod', then run this again.\n`,
    );
    return 1;
  }
  const id = dependencies.bootstrapId;
  if (id === "") {
    stderr(
      "create-superuser: core-backend was started without SUPERUSER_BOOTSTRAP_ID. Run 'make prod': it writes one into .env.prod and starts Core with it.\n",
    );
    return 1;
  }
  // Checked before anything is created: an account under an id Core does not
  // list would exist without superuser rights.
  if (!dependencies.superuserIds.includes(id)) {
    stderr(
      `create-superuser: ${id} is not in this core-backend's SUPERUSER_USER_IDS. Check how docker-compose.base.yml builds SUPERUSER_USER_IDS.\n`,
    );
    return 1;
  }
  if (checkOnly) {
    stdout(`create-superuser: ready to create the superuser account ${id}\n`);
    return 0;
  }

  const lines = (await dependencies.readInput()).split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length !== 2) {
    stderr("create-superuser: expected two lines on stdin: the email, then the password\n");
    return 1;
  }
  const [email, password] = lines as [string, string];

  let result: SuperuserAccountResult;
  try {
    result = await dependencies.create({ id, email, password });
  } catch (error: unknown) {
    // createSuperuserAccount's messages name the id and the email, never the
    // password.
    const message = error instanceof Error ? error.message : String(error);
    stderr(`create-superuser: ${message}\n`);
    return 1;
  }
  if (result === "erased") {
    stderr(
      `create-superuser: the account ${id} was deleted and cannot sign in. Empty SUPERUSER_BOOTSTRAP_ID in .env.prod, run 'make prod' for a new id, then run this again.\n`,
    );
    return 1;
  }
  if (result === "exists") {
    stdout(`create-superuser: the account ${id} already exists; nothing was changed, its password included\n`);
    return 0;
  }
  stdout(`create-superuser: created the superuser account ${id}\n`);
  return 0;
}
