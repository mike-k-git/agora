import { resolve } from "node:path";

import { config as loadEnvironment } from "dotenv";
import { z } from "zod";

import {
  DEFAULT_ERASURE_LEASE_SECONDS,
  DEFAULT_ERASURE_REQUEST_TIMEOUT_MS,
  erasureDispatchBudgetSeconds,
} from "../modules/auth/erasure-delivery-budget";

const workspaceRoot = resolve(__dirname, "../../../..");
const developmentAccessTokenSecret =
  "EzCXptP8M7Mw+Ae8pXXy4hpxsWsYmguKjhNOq6ELKkg=";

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

const base64SecretSchema = z
  .string()
  .regex(
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u,
    "must be valid base64",
  )
  .transform((value) => Buffer.from(value, "base64"))
  .refine((value) => value.byteLength >= 32, {
    message: "must decode to at least 32 bytes",
  });

function isWeakSecret(secret: Buffer): boolean {
  const text = secret.toString("utf8").toLowerCase();
  const knownPatterns = [
    "0123456789",
    "abcdefghijklmnopqrstuvwxyz",
    "default",
    "example",
    "password",
    "placeholder",
    "qwerty",
    "secret",
  ];
  const looksLikePlaceholder =
    knownPatterns.some((pattern) => text.includes(pattern)) ||
    /(change.?me|replace.?me)/u.test(text);
  const frequencies = new Map<number, number>();

  for (const byte of secret) {
    frequencies.set(byte, (frequencies.get(byte) ?? 0) + 1);
  }

  const estimatedEntropyBits = [...frequencies.values()].reduce(
    (entropy, frequency) => {
      const probability = frequency / secret.length;
      return entropy - probability * Math.log2(probability) * secret.length;
    },
    0,
  );
  const repeatedPattern = Array.from(
    { length: Math.min(16, Math.floor(secret.length / 2)) },
    (_, index) => index + 1,
  ).some(
    (patternLength) =>
      secret.length % patternLength === 0 &&
      secret.every(
        (byte, index) => byte === secret[index % patternLength],
      ),
  );
  const step = (secret[1] - secret[0] + 256) % 256;
  const sequentialPattern = secret.every(
    (byte, index) => byte === (secret[0] + step * index) % 256,
  );

  return (
    looksLikePlaceholder ||
    estimatedEntropyBits <= 128 ||
    repeatedPattern ||
    sequentialPattern
  );
}

const environmentSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    DATABASE_URL: z.string().min(1),
    API_DOCUMENTATION_ENABLED: booleanEnvironmentVariableSchema.optional(),
    CORE_ACCESS_TOKEN_SECRET: base64SecretSchema,
    CORE_LIFECYCLE_LOCK_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3_000)
      .default(3_000),
    CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(2)
      .max(4_000)
      .default(4_000),
    REFRESH_CLEANUP_ENABLED: booleanEnvironmentVariableSchema.optional(),
    REFRESH_CLEANUP_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(86_400)
      .default(3600),
    REFRESH_CLEANUP_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(10_000)
      .default(100),
    CORE_VOTING_ENABLED: booleanEnvironmentVariableSchema.optional(),
    CORE_VOTING_PROFILE_JSON: z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional()),
    CORE_VOTING_RPC_URL: z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional()),
    VMS_USER_PRIVATE_KEY_BASE64: z.preprocess((value) => value === "" ? undefined : value, z.string().min(1).optional()),
    VMS_URL: z.string().url().optional(),
    VMS_SERVICE_PRIVATE_KEY_BASE64: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).optional(),
    ),
    VMS_ERASURE_PRIVATE_KEY_BASE64: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).optional(),
    ),
    ERASURE_DELIVERY_ENABLED: booleanEnvironmentVariableSchema.optional(),
    ERASURE_DELIVERY_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(86_400)
      .default(30),
    ERASURE_DELIVERY_BATCH_SIZE: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10),
    ERASURE_DELIVERY_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(100)
      .max(30_000)
      .default(DEFAULT_ERASURE_REQUEST_TIMEOUT_MS),
    ERASURE_DELIVERY_LEASE_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(86_400)
      .default(DEFAULT_ERASURE_LEASE_SECONDS),
    ERASURE_DELIVERY_MAX_BACKOFF_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(86_400)
      .default(3_600),
    // Mail (#183). The defaults reach Mailpit in the stack; real delivery
    // needs its own host, TLS and login (#204).
    SMTP_HOST: z.string().min(1).default("mailpit"),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(1025),
    SMTP_SECURE: booleanEnvironmentVariableSchema.optional(),
    SMTP_USER: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).optional(),
    ),
    SMTP_PASSWORD: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().min(1).optional(),
    ),
    MAIL_FROM: z.string().min(1).default("Agora <no-reply@agora.localhost>"),
    PUBLIC_APP_ORIGIN: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.url().optional(),
    ),
    MAIL_SEND_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(30_000)
      .default(10_000),
    MAIL_RETRY_DELAYS_MS: z
      .string()
      .default("2000,5000")
      .transform((value) =>
        value.trim() === ""
          ? []
          : value.split(",").map((part) => Number(part.trim())),
      )
      .pipe(z.array(z.number().int().min(0).max(60_000)).max(5)),
    MAIL_ADDRESS_LIMIT: z.coerce.number().int().min(1).max(100).default(3),
    MAIL_ADDRESS_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86_400)
      .default(900),
    SUPERUSER_USER_IDS: z
      .string()
      .optional()
      .transform((value) =>
        (value ?? "")
          .split(",")
          .map((part) => part.trim())
          .filter((part) => part.length > 0),
      ),
  })
  .superRefine((environment, context) => {
    if (
      environment.CORE_LIFECYCLE_LOCK_TIMEOUT_MS >=
      environment.CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS
    ) {
      context.addIssue({
        code: "custom",
        path: ["CORE_LIFECYCLE_LOCK_TIMEOUT_MS"],
        message: "must be below CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS",
      });
    }

    if (environment.CORE_VOTING_ENABLED === true) {
      for (const field of ["CORE_VOTING_PROFILE_JSON", "CORE_VOTING_RPC_URL", "VMS_URL",
        "VMS_SERVICE_PRIVATE_KEY_BASE64", "VMS_USER_PRIVATE_KEY_BASE64"] as const) {
        if (environment[field] === undefined) context.addIssue({ code: "custom", path: [field],
          message: "is required when CORE_VOTING_ENABLED is true" });
      }
    }

    if (environment.ERASURE_DELIVERY_ENABLED === true) {
      if (environment.VMS_URL === undefined) {
        context.addIssue({
          code: "custom",
          path: ["VMS_URL"],
          message: "is required when ERASURE_DELIVERY_ENABLED is true",
        });
      }
      if (environment.VMS_ERASURE_PRIVATE_KEY_BASE64 === undefined) {
        context.addIssue({
          code: "custom",
          path: ["VMS_ERASURE_PRIVATE_KEY_BASE64"],
          message:
            "is required when ERASURE_DELIVERY_ENABLED is true",
        });
      }
    }

    if (
      environment.ERASURE_DELIVERY_ENABLED === true &&
      Number.isSafeInteger(environment.ERASURE_DELIVERY_REQUEST_TIMEOUT_MS) &&
      environment.ERASURE_DELIVERY_REQUEST_TIMEOUT_MS >= 100 &&
      environment.ERASURE_DELIVERY_REQUEST_TIMEOUT_MS <= 30_000 &&
      environment.ERASURE_DELIVERY_LEASE_SECONDS <=
      erasureDispatchBudgetSeconds(environment.ERASURE_DELIVERY_REQUEST_TIMEOUT_MS)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ERASURE_DELIVERY_LEASE_SECONDS"],
        message:
          "must cover the HTTP timeout plus completion transaction and margin",
      });
    }

    if ((environment.SMTP_USER === undefined) !== (environment.SMTP_PASSWORD === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["SMTP_PASSWORD"],
        message: "SMTP_USER and SMTP_PASSWORD are set together or not at all",
      });
    }

    if (environment.PUBLIC_APP_ORIGIN !== undefined) {
      const url = new URL(environment.PUBLIC_APP_ORIGIN);
      const value = environment.PUBLIC_APP_ORIGIN.replace(/\/$/u, "");
      // The URL parser drops the default port from url.origin.
      const explicitDefault = url.protocol === "https:" && value === url.origin + ":443";
      if (value !== url.origin && !explicitDefault) {
        context.addIssue({
          code: "custom",
          path: ["PUBLIC_APP_ORIGIN"],
          message: "must be an origin only (scheme, host, port), with no path or query",
        });
      }
      if (environment.NODE_ENV === "production" && url.protocol !== "https:") {
        context.addIssue({
          code: "custom",
          path: ["PUBLIC_APP_ORIGIN"],
          message: "must use https in production",
        });
      }
    } else if (environment.NODE_ENV === "production") {
      context.addIssue({
        code: "custom",
        path: ["PUBLIC_APP_ORIGIN"],
        message: "is required in production: mail links are built from it",
      });
    }

    const isDevelopmentSecret = environment.CORE_ACCESS_TOKEN_SECRET.equals(
      Buffer.from(developmentAccessTokenSecret, "base64"),
    );

    if (environment.NODE_ENV === "production" && isDevelopmentSecret) {
      context.addIssue({
        code: "custom",
        path: ["CORE_ACCESS_TOKEN_SECRET"],
        message: "must not use the development-only value in production",
      });
    } else if (
      !isDevelopmentSecret &&
      isWeakSecret(environment.CORE_ACCESS_TOKEN_SECRET)
    ) {
      context.addIssue({
        code: "custom",
        path: ["CORE_ACCESS_TOKEN_SECRET"],
        message: "must be random and must not be a placeholder",
      });
    }
  })
  .transform((value) => ({
    ...value,
    API_DOCUMENTATION_ENABLED:
      value.API_DOCUMENTATION_ENABLED ?? value.NODE_ENV !== "production",
    CORE_VOTING_ENABLED: value.CORE_VOTING_ENABLED ?? false,
    REFRESH_CLEANUP_ENABLED: value.REFRESH_CLEANUP_ENABLED ?? true,
    ERASURE_DELIVERY_ENABLED: value.ERASURE_DELIVERY_ENABLED ?? false,
    SMTP_SECURE: value.SMTP_SECURE ?? false,
    PUBLIC_APP_ORIGIN: value.PUBLIC_APP_ORIGIN ?? "https://localhost:8443",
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

export function parseEnvironment(
  values: Record<string, string | undefined>,
): Environment {
  const databaseUrl = values.DATABASE_URL ?? values.CORE_DATABASE_URL;
  const result = environmentSchema.safeParse({
    ...values,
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

export function getEnvironment(): Environment {
  return parseEnvironment(process.env);
}
