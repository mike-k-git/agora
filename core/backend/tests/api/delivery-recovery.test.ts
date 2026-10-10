import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { runRecoveryCli } from "../../src/modules/delivery/recovery-cli";
import {
  createRecoveryService, InvalidRecoveryInputError, RecoveryRefusedError, sanitizeRecoveryErrorCode,
  type RecoveryActor, type RecoveryRepository, type RecoveryRequest,
} from "../../src/modules/delivery/recovery";

const actor: RecoveryActor = { uid: 1000, gid: 1000 };
const request: RecoveryRequest = { kind: "open", jobId: randomUUID(), action: "requeue", requestId: randomUUID(), expectedStatus: "blocked", expectedAttemptCount: 3, reasonCode: "provider_recovered" };
const time = new Date("2026-10-10T12:00:00.000Z");

test("inspection error codes use an allowlist rather than permitting identifier-shaped account data", () => {
  for (const value of [null, "secret_account_name", "error_for_subject_1234", "secret@example.test", "http_500_private"]) assert.equal(sanitizeRecoveryErrorCode(value), null);
  for (const value of ["http_500", "http_409", "transport_failure", "open_receipt_conflict", "erasure_signing_failure"]) assert.equal(sanitizeRecoveryErrorCode(value), value);
});
function repository(overrides: Partial<RecoveryRepository> = {}): RecoveryRepository {
  return {
    inspect: async (target) => ({ ...target, status: "blocked", attemptCount: 3, lastErrorCode: "http_500", leasePresent: false, leaseActive: false, leaseExpiresAt: null, nextAttemptAt: time, providerReceiptRecorded: false, dispatchingAttemptCount: 0, unresolvedAttemptCount: 2, legacyAttemptCount: 1 }),
    recover: async (input) => ({ kind: input.kind, jobId: input.jobId, requestId: input.requestId, action: input.action, requeuedAt: time, alreadyApplied: false }),
    ...overrides,
  };
}
function args(input: RecoveryRequest = request): string[] {
  return [input.action, "--kind", input.kind, "--id", input.jobId, "--request-id", input.requestId,
    "--expected-status", input.expectedStatus, "--expected-attempt-count", String(input.expectedAttemptCount), "--reason-code", input.reasonCode];
}
async function cli(input: string[], repo = repository(), options: { actor?: RecoveryActor; connectError?: Error; disconnectError?: Error } = {}) {
  const stdout: string[] = [], stderr: string[] = [];
  let connects = 0, disconnects = 0, contexts = 0;
  const exit = await runRecoveryCli(input, {
    connect: () => {
      connects++;
      if (options.connectError) throw options.connectError;
      return { repository: repo, disconnect: async () => { disconnects++; if (options.disconnectError) throw options.disconnectError; } };
    },
    executionContext: () => { contexts++; return options.actor ?? actor; },
    stdout: (value) => stdout.push(value), stderr: (value) => stderr.push(value),
  });
  return { exit, stdout: stdout.join(""), stderr: stderr.join(""), connects, disconnects, contexts };
}

test("recovery service restricts actions and reason codes before repository access", async () => {
  let calls = 0;
  const service = createRecoveryService(repository({ recover: async (input) => { calls++; return { kind: input.kind, jobId: input.jobId, requestId: input.requestId, action: input.action, requeuedAt: time, alreadyApplied: false }; } }));
  for (const input of [
    { ...request, kind: "seal" }, { ...request, jobId: "invalid" }, { ...request, actor: actor },
    { ...request, expectedStatus: "pending" }, { ...request, expectedStatus: "delivered" },
    { ...request, expectedAttemptCount: -1 }, { ...request, expectedAttemptCount: 1.5 },
    { ...request, action: "replay-erasure" }, { ...request, reasonCode: "provider_restore" },
    { ...request, kind: "erasure", action: "replay-erasure", expectedStatus: "blocked", reasonCode: "provider_restore" },
  ]) assert.throws(() => service.recover(input, actor), InvalidRecoveryInputError);
  assert.throws(() => service.recover(request, { uid: -1, gid: 1000 }), InvalidRecoveryInputError);
  assert.equal(calls, 0);
  await service.recover(request, actor);
  for (const expectedStatus of ["delivered", "duplicate"] as const) {
    await service.recover({ ...request, kind: "erasure", action: "replay-erasure", expectedStatus, reasonCode: "provider_restore" }, actor);
  }
  assert.equal(calls, 3);
});

test("CLI help and invalid arguments open no database connection and reveal no input", async () => {
  const help = await cli(["--help"]);
  assert.equal(help.exit, 0); assert.match(help.stdout, /Deployment-operator/); assert.equal(help.connects, 0);
  for (const invalid of [[], ["repair"], ["inspect", "--kind", "open"], [...args(), "--actor", "secret@example.test"],
    [...args(), "--kind", "erasure"], args().map((value) => value === "3" ? "03" : value),
    ["inspect", "--kind", "open", "--id", request.jobId, "--reason-code", "provider_recovered"]]) {
    const result = await cli(invalid);
    assert.equal(result.exit, 2); assert.equal(result.connects, 0);
    assert.equal(result.stderr, '{"ok":false,"error":"invalid_arguments"}\n');
    assert.equal(result.stdout, "");
  }
});

test("CLI inspect exposes metadata and never asks for operator identity", async () => {
  const result = await cli(["inspect", "--kind", "erasure", "--id", request.jobId]);
  assert.equal(result.exit, 0); assert.equal(result.contexts, 0); assert.equal(result.disconnects, 1);
  const output = JSON.parse(result.stdout);
  assert.equal(output.result.unresolvedAttemptCount, 2); assert.equal(output.result.legacyAttemptCount, 1);
  assert.equal(output.result.nextAttemptAt, time.toISOString());
  assert.ok(!/payload|subject|leaseToken|actor|uid|gid/.test(result.stdout));
});

test("CLI forwards explicit request fences and trusted execution context without printing identity", async () => {
  let received: unknown;
  const result = await cli(args(), repository({ recover: async (input, context) => {
    received = { input, context };
    return { kind: input.kind, jobId: input.jobId, requestId: input.requestId, action: input.action, requeuedAt: time, alreadyApplied: true };
  } }));
  assert.equal(result.exit, 0); assert.deepEqual(received, { input: request, context: actor });
  assert.equal(JSON.parse(result.stdout).result.alreadyApplied, true);
  assert.ok(!/uid|gid|reasonCode/.test(result.stdout));
});

test("CLI sanitizes refusal, connection, persistence and cleanup failures", async () => {
  for (const code of ["state_changed", "request_conflict", "lease_present", "not_found", "unsupported_job"] as const) {
    const result = await cli(args(), repository({ recover: async () => { throw new RecoveryRefusedError(code); } }));
    assert.equal(result.exit, 1); assert.equal(result.disconnects, 1);
    assert.deepEqual(JSON.parse(result.stderr), { ok: false, error: code });
  }
  const secret = new Error("postgresql://user:password@db/private subject secret@example.test");
  for (const result of [await cli(args(), repository(), { connectError: secret }),
    await cli(args(), repository({ recover: async () => { throw secret; } })),
    await cli(args(), repository(), { disconnectError: secret })]) {
    assert.equal(result.exit, 1); assert.equal(result.stdout, "");
    assert.equal(result.stderr, '{"ok":false,"error":"recovery_failed"}\n');
  }
});
