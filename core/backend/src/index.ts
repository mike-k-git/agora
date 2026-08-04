import { buildApp } from "./app";
import { getEnvironment } from "./config/environment";
import { createDatabaseClient } from "./database/prisma";
import { createAccessTokenService } from "./modules/auth/access-token";
import { createPasswordService } from "./modules/auth/password";
import { createRefreshCredentialService } from "./modules/auth/refresh-credential";
import { createAuthRepository } from "./modules/auth/repository";
import { createAuthService } from "./modules/auth/service";

async function start(): Promise<void> {
  const environment = getEnvironment();
  const database = createDatabaseClient(environment.DATABASE_URL);
  const passwords = await createPasswordService();
  const accessTokens = createAccessTokenService(
    environment.CORE_ACCESS_TOKEN_SECRET,
  );
  const auth = createAuthService({
    repository: createAuthRepository(database.prisma),
    passwords,
    accessTokens,
    refreshCredentials: createRefreshCredentialService(),
  });
  const app = buildApp({
    auth,
    database,
    documentationEnabled: environment.API_DOCUMENTATION_ENABLED,
  });
  let shutdownStarted = false;

  async function shutdown(signal: NodeJS.Signals): Promise<void> {
    if (shutdownStarted) {
      return;
    }

    shutdownStarted = true;
    app.log.info({ signal }, "Shutting down Core backend");

    try {
      await app.close();
    } catch (error) {
      app.log.error({ err: error }, "HTTP server shutdown failed");
      process.exitCode = 1;
    }

    try {
      await database.disconnect();
    } catch (error) {
      app.log.error({ err: error }, "Database shutdown failed");
      process.exitCode = 1;
    }
  }

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await app.listen({ host: "0.0.0.0", port: environment.PORT });
  } catch (error) {
    app.log.error({ err: error }, "Core backend startup failed");
    await database.disconnect();
    process.exitCode = 1;
  }
}

void start().catch((error: unknown) => {
  console.error("Core backend initialization failed", error);
  process.exitCode = 1;
});
