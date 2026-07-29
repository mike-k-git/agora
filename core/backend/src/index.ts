import { buildApp } from "./app";
import { getEnvironment } from "./config/environment";
import { createDatabaseClient } from "./database/prisma";

async function start(): Promise<void> {
  const environment = getEnvironment();
  const database = createDatabaseClient(environment.DATABASE_URL);
  const app = buildApp({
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
