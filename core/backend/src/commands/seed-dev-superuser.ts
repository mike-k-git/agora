import { createDatabaseClient } from "../database/prisma";
import { createPasswordService } from "../modules/auth/password";
import { createSuperuserAccount } from "../modules/auth/superuser-account";

// Run by the core-seed-dev service (docker-compose.dev.yml), never in prod.
const DEV_SUPERUSER_EMAIL = "superuser@agora.local";

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL ?? "";
  const id = process.env.SUPERUSER_BOOTSTRAP_ID ?? "";
  const password = process.env.DEV_SUPERUSER_PASSWORD ?? "";
  if (url === "") {
    process.stderr.write("seed-dev-superuser: DATABASE_URL is empty\n");
    return 1;
  }
  if (id === "" || password === "") {
    process.stderr.write(
      "seed-dev-superuser: SUPERUSER_BOOTSTRAP_ID or DEV_SUPERUSER_PASSWORD is empty in .env.dev. Run 'make init-keys'.\n",
    );
    return 1;
  }

  const database = createDatabaseClient(url);
  try {
    const result = await createSuperuserAccount(
      database.prisma,
      await createPasswordService(),
      { id, email: DEV_SUPERUSER_EMAIL, password },
    );
    if (result === "erased") {
      process.stderr.write(
        `seed-dev-superuser: the superuser account ${id} was deleted and cannot sign in. Empty SUPERUSER_BOOTSTRAP_ID in .env.dev and run 'make init-keys' to create a new one.\n`,
      );
      return 1;
    }
    process.stdout.write(
      result === "created"
        ? `seed-dev-superuser: created ${DEV_SUPERUSER_EMAIL} with id ${id}\n`
        : `seed-dev-superuser: account ${id} exists, left alone\n`,
    );
    return 0;
  } finally {
    await database.disconnect();
  }
}

void main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`seed-dev-superuser: ${message}\n`);
    process.exitCode = 1;
  });
