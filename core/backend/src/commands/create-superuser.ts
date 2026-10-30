import { getEnvironment } from "../config/environment";
import { createDatabaseClient } from "../database/prisma";
import { createPasswordService } from "../modules/auth/password";
import { createSuperuserAccount } from "../modules/auth/superuser-account";
import { runCreateSuperuserCli } from "../modules/auth/superuser-create-cli";

// Prod: run inside core-backend by `make superuser-create`. Core's own
// loader, so the id list and the database are the ones Core runs with; the
// id is passed in by docker-compose.base.yml.
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<number> {
  const environment = getEnvironment();
  return runCreateSuperuserCli(process.argv.slice(2), {
    readInput: readStdin,
    nodeEnvironment: environment.NODE_ENV,
    bootstrapId: (process.env.SUPERUSER_BOOTSTRAP_ID ?? "").trim(),
    superuserIds: environment.SUPERUSER_USER_IDS,
    create: async (input) => {
      const database = createDatabaseClient(environment.DATABASE_URL);
      try {
        const passwords = await createPasswordService();
        return await createSuperuserAccount(database.prisma, passwords, input);
      } finally {
        await database.disconnect();
      }
    },
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  });
}

void main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`create-superuser: ${message}\n`);
    process.exitCode = 1;
  });
