import { resolve } from "node:path";

import { config as loadEnvironment } from "dotenv";
import { defineConfig } from "prisma/config";

loadEnvironment({
  path: resolve(process.cwd(), "../../.env"),
  quiet: true,
});
loadEnvironment({
  path: resolve(process.cwd(), "../../.env.dev"),
  quiet: true,
});

const databaseUrl = process.env.DATABASE_URL ?? process.env.CORE_DATABASE_URL;

if (databaseUrl === undefined) {
  throw new Error("DATABASE_URL or CORE_DATABASE_URL is required");
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: databaseUrl,
  },
});
