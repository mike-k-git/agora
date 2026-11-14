import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { format } from "node:util";
import { runInNewContext } from "node:vm";

import Fastify from "fastify";
import ts from "typescript";

import { createApplicationLifecycle } from "../../src/application-lifecycle";
import { getSafeErrorMetadata } from "../../src/middleware/log-safety";

// Execute the actual entrypoint, not a duplicate lifecycle implementation.
// Only composition dependencies/process signals are replaced; error records
// pass through the real Fastify/Pino logger and initialization uses util.format.
// No socket, database, timer worker, key or real process signal is involved.
const entrypoint = ts.transpileModule(readFileSync(resolve(__dirname, "../../src/index.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2024 },
}).outputText;
const sentinel = "synthetic-private-lifecycle-value";
const factories = new Set([
  "./modules/auth/erasure-delivery-repository", "./modules/auth/access-token",
  "./modules/auth/password", "./modules/auth/refresh-credential", "./modules/auth/repository",
  "./modules/auth/service", "./modules/invitations/invitation-token", "./modules/invitations/repository",
  "./modules/invitations/service", "./modules/memberships/repository", "./modules/memberships/service",
  "./modules/organization-requests/repository", "./modules/organization-requests/service",
  "./modules/organizations/repository", "./modules/organizations/service", "./modules/auth/vms-erasure-client",
  "./modules/auth/export-unit-ballots",
]);
const initializationStages = ["initialization", "motion-setup", "mail-setup", "notice-setup"] as const;
type Stage = (typeof initializationStages)[number] | "listen" | "refresh-start" | "erasure-start" | "refresh-stop" | "erasure-stop" | "http-close" | "disconnect";

async function exercise(stages: readonly Stage[], failure: unknown) {
  const chunks: string[] = [], consoleLines: string[] = [], calls: string[] = [];
  const stream = new Writable({ write(chunk, _encoding, done) { chunks.push(String(chunk)); done(); } });
  const logger = Fastify({ logger: { level: "info", stream } });
  const listeners = new Map<string, () => void>();
  const processStub = { exitCode: 0, on(signal: string, handler: () => void) { listeners.set(signal, handler); } };
  const step = (stage: Stage) => { calls.push(stage); if (stages.includes(stage)) throw failure; };
  const database = { prisma: {}, async disconnect() { step("disconnect"); } };
  const mail = {}, motionCatalog = {}, motionPublication = {};
  const accountExportRoutes = () => {};
  const publicationNoticeRoutes = () => {};
  const notices = {};
  const app = {
    log: logger.log,
    register(plugin: unknown, options: { prisma?: unknown; mail?: unknown; notices?: unknown }) {
      if (plugin === publicationNoticeRoutes) {
        assert.equal(options.notices, notices);
      } else {
        assert.equal(plugin, accountExportRoutes);
        assert.equal(options.prisma, database.prisma);
        assert.equal(options.mail, mail);
      }
    },
    async listen() { step("listen"); },
    async close() { step("http-close"); },
  };
  const modules: Record<string, object> = {
    "./application-lifecycle": { createApplicationLifecycle },
    "./modules/auth/account-export": { accountExportRoutes },
    "./modules/notifications/publication-notices": { createPublicationNotices: () => notices },
    "./modules/notifications/routes": { publicationNoticeRoutes },
    "./modules/motions/voting-application": { createVotingApplication: () => undefined },
    "./middleware/log-safety": { getSafeErrorMetadata },
    "./config/environment": { getEnvironment() { step("initialization"); return {
      CORE_LIFECYCLE_LOCK_TIMEOUT_MS: 250, CORE_LIFECYCLE_STATEMENT_TIMEOUT_MS: 1_000,
      SUPERUSER_USER_IDS: [], ERASURE_DELIVERY_ENABLED: true, VMS_URL: "http://synthetic-vms",
      VMS_ERASURE_PRIVATE_KEY_BASE64: sentinel, SMTP_HOST: "synthetic-smtp.invalid", SMTP_PORT: 2525,
    }; } },
    "./database/prisma": { createDatabaseClient: () => database },
    "./modules/motions/setup": { createMotionServices(pool: unknown, bounds: { lockTimeoutMs: number; statementTimeoutMs: number }) {
      step("motion-setup");
      assert.equal(pool, database.prisma);
      assert.equal(bounds.lockTimeoutMs, 250);
      assert.equal(bounds.statementTimeoutMs, 1_000);
      return { motionCatalog, motionPublication };
    } },
    "./app": { buildApp(options: { motionCatalog: unknown; motionPublication: unknown }) {
      assert.equal(options.motionCatalog, motionCatalog);
      assert.equal(options.motionPublication, motionPublication);
      return app;
    } },
    "./modules/mail/setup": { createMailServiceFromEnvironment(environment: { SMTP_HOST: string; SMTP_PORT: number }, suppliedLogger: unknown) {
      step("mail-setup");
      assert.equal(suppliedLogger, logger.log);
      assert.equal(environment.SMTP_HOST, "synthetic-smtp.invalid");
      assert.equal(environment.SMTP_PORT, 2525);
      return mail;
    } },
    "./modules/auth/account-erasure-notice": { createAccountErasureNotices(options: { mail: unknown; logger: unknown }) {
      step("notice-setup");
      assert.equal(options.mail, mail);
      assert.equal(options.logger, logger.log);
      return { prepare() { throw new Error("Lifecycle harness sends no account requests"); } };
    } },
    "./modules/auth/cleanup": { createRefreshCleanupService: () => ({ start() { step("refresh-start"); }, async stop() { step("refresh-stop"); }, async drain() {} }) },
    "./modules/auth/erasure-delivery": { createErasureDeliveryService: () => ({ start() { step("erasure-start"); }, async stop() { step("erasure-stop"); }, async drain() {} }) },
  };
  try {
    runInNewContext(entrypoint, {
      exports: {}, process: processStub,
      console: { error(...args: unknown[]) { consoleLines.push(format(...args)); } },
      require(name: string) {
        if (modules[name]) return modules[name];
        assert.ok(factories.has(name), "Unexpected entrypoint dependency: update the explicit harness");
        return new Proxy({}, { get: () => () => ({}) });
      },
    }, { filename: "core-backend-entrypoint.cjs" });
    await new Promise<void>((done) => setImmediate(done));
    if (!stages.some((stage) => [...initializationStages, "listen", "refresh-start", "erasure-start"].includes(stage))) {
      assert.equal(listeners.size, 2);
      listeners.get("SIGTERM")!();
      listeners.get("SIGINT")!();
      await new Promise<void>((done) => setImmediate(done));
    }
    return { calls, exitCode: processStub.exitCode, consoleLines,
      records: chunks.join("").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>),
      output: chunks.join("") + consoleLines.join("\n") };
  } finally { await logger.close(); }
}

for (const stage of [...initializationStages, "listen", "refresh-start", "erasure-start", "refresh-stop", "erasure-stop", "http-close", "disconnect"] as const) {
  for (const scenario of ["nested", "getters", "known-code", "unknown-code", "non-error"] as const) {
    test(`${stage} logs only safe lifecycle diagnostics: ${scenario}`, async () => {
      let getterCalls = 0;
      const error: unknown = scenario === "non-error" ? { password: sentinel, cause: { token: sentinel } }
        : Object.assign(new Error(sentinel, { cause: new Error(sentinel) }), { connectionString: sentinel, payload: { token: sentinel } });
      if (error instanceof Error) {
        if (scenario === "getters") {
          for (const key of ["name", "code", "message", "stack", "cause", "toJSON"]) {
            Object.defineProperty(error, key, { configurable: true, get() { getterCalls++; return sentinel; } });
          }
        } else {
          Object.defineProperty(error, "name", { value: scenario === "known-code" ? "PrismaClientKnownRequestError" : sentinel });
          Object.defineProperty(error, "code", { value: scenario === "known-code" ? "P1001" : sentinel });
        }
      }
      const result = await exercise([stage], error);
      assert.equal(result.exitCode, 1);
      assert.equal(result.output.includes(sentinel), false, "Private sentinel reached lifecycle output");
      assert.equal(getterCalls, 0);
      const expected = scenario === "known-code" ? { errorType: "PrismaClientKnownRequestError", errorCode: "P1001" }
        : { errorType: scenario === "non-error" ? "object" : "Error" };
      if (initializationStages.some((entry) => entry === stage)) {
        assert.deepEqual(result.consoleLines, [format("Core backend initialization failed", expected)]);
        assert.equal(result.records.length, 0);
      } else {
        const errors = result.records.filter((record) => record.level === 50);
        assert.equal(errors.length, 1);
        const { level, time, pid, hostname, msg, ...metadata } = errors[0]!;
        const { stage: lifecycleStage, ...safeMetadata } = metadata;
        assert.equal(typeof lifecycleStage, "string");
        assert.deepEqual(safeMetadata, expected);
        assert.equal(typeof msg, "string");
        assert.equal(result.consoleLines.length, ["listen", "refresh-start", "erasure-start"].includes(stage) ? 1 : 0);
      }
      if (stage.endsWith("-stop") || stage === "http-close" || stage === "disconnect") {
        const disconnects = result.calls.filter((call) => call === "disconnect").length;
        assert.equal(disconnects, stage === "disconnect" ? 1 : 0, "failed drain/HTTP close must retain the pool");
        assert.equal(result.calls.filter((call) => call === "refresh-stop").length, 1);
        assert.equal(result.calls.filter((call) => call === "erasure-stop").length, 1);
        assert.equal(result.calls.filter((call) => call === "http-close").length, 1);
      }
    });
  }
}

test("startup and failed cleanup both retain only safe diagnostics", async () => {
  const result = await exercise(["listen", "disconnect"], new Error(sentinel));
  assert.equal(result.exitCode, 1);
  assert.equal(result.records.filter((record) => record.level === 50).length, 2);
  assert.deepEqual(result.consoleLines, [format("Core backend initialization failed", { errorType: "Error" })]);
  assert.equal(result.output.includes(sentinel), false);
});

test("all shutdown failures remain independent and healthy lifecycle keeps normal messages/exit behavior", async () => {
  const failures = await exercise(["refresh-stop", "erasure-stop", "http-close", "disconnect"], new TypeError(sentinel));
  assert.equal(failures.records.filter((record) => record.level === 50).length, 3);
  assert.equal(failures.calls.includes("disconnect"), false);
  assert.equal(failures.output.includes(sentinel), false);
  assert.equal(failures.exitCode, 1);
  const healthy = await exercise([], undefined);
  assert.equal(healthy.exitCode, 0);
  assert.deepEqual(healthy.records.map((record) => record.msg), ["Mail service configured", "Shutting down Core backend"]);
  assert.equal(healthy.records[0]!.smtpHost, "synthetic-smtp.invalid");
  assert.equal(healthy.records[0]!.smtpPort, 2525);
  assert.equal(healthy.records[1]!.signal, "SIGTERM");
  assert.deepEqual(healthy.calls, [...initializationStages, "listen", "refresh-start", "erasure-start",
    "refresh-stop", "erasure-stop", "http-close", "disconnect"]);
  assert.equal(healthy.consoleLines.length, 0);
});
