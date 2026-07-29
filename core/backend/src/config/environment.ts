import { resolve } from "node:path";

import { config as loadEnvironment } from "dotenv";
import { z } from "zod";

const workspaceRoot = resolve(__dirname, "../../../..");

loadEnvironment({ path: resolve(workspaceRoot, ".env"), quiet: true });

const environmentFile =
  process.env.NODE_ENV === "production"
    ? ".env.prod"
    : process.env.NODE_ENV === "test"
      ? ".env.test"
      : ".env.dev";

loadEnvironment({ path: resolve(workspaceRoot, environmentFile), quiet: true });

const booleanEnvironmentVariableSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    DATABASE_URL: z.string().min(1),
    API_DOCUMENTATION_ENABLED: booleanEnvironmentVariableSchema.optional(),
  })
  .transform((value) => ({
    ...value,
    API_DOCUMENTATION_ENABLED:
      value.API_DOCUMENTATION_ENABLED ?? value.NODE_ENV !== "production",
  }));

export type Environment = z.infer<typeof environmentSchema>;

function isPostgreSqlUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "postgres:" || url.protocol === "postgresql:";
  } catch {
    return false;
  }
}

export function getEnvironment(): Environment {
  const databaseUrl =
    process.env.DATABASE_URL ?? process.env.CORE_DATABASE_URL;
  const result = environmentSchema.safeParse({
    ...process.env,
    DATABASE_URL: databaseUrl,
  });

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
      .join("; ");

    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  if (!isPostgreSqlUrl(result.data.DATABASE_URL)) {
    throw new Error(
      "Invalid environment configuration: DATABASE_URL must be a PostgreSQL URL",
    );
  }

  return result.data;
}
