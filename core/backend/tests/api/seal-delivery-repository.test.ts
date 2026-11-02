import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PrismaClient } from "../../src/generated/prisma/client";
import { createSealDeliveryRepository, InvalidSealDeliveryInputError, type SealDeliveryClaim } from "../../src/modules/motions/seal-delivery-repository";
import { sealFailureDiagnosticSchema, sealLocalFailureSchema, type SealFailureDiagnostic, type SealLocalFailure } from "../../src/modules/motions/seal-delivery-disposition";
import { parseRecoveryTarget, sanitizeRecoveryErrorCode } from "../../src/modules/delivery/recovery";

test("SEAL repository rejects malformed input before database IO", async () => {
  const prisma = new Proxy({}, { get() { assert.fail("Unexpected database IO"); } }) as PrismaClient;
  for (const retryGapSeconds of [0, -1, 1.5, NaN, Infinity, 86401]) {
    assert.throws(() => createSealDeliveryRepository(prisma, { retryGapSeconds }), InvalidSealDeliveryInputError);
  }
  const repository = createSealDeliveryRepository(prisma, { retryGapSeconds: 1 });
  const target = { motionId: randomUUID(), commandId: randomUUID() };
  const claim: SealDeliveryClaim = { ...target, type: "SEAL", attemptCount: 1, leaseToken: randomUUID(), leaseExpiresAt: new Date() };
  for (const limit of [0, 101, 1.5, NaN]) await assert.rejects(repository.listPendingCandidates(limit), InvalidSealDeliveryInputError);
  await assert.rejects(repository.listPendingCandidates(1, "bad"), InvalidSealDeliveryInputError);
  await assert.rejects(repository.tryClaim({ ...target, commandId: "bad" }, 1), InvalidSealDeliveryInputError);
  await assert.rejects(repository.tryClaim(target, 0), InvalidSealDeliveryInputError);
  await assert.rejects(repository.beginDispatch(claim, 0), InvalidSealDeliveryInputError);
  for (const invalid of [null, {}, { ...claim, type: "OPEN" }, { ...claim, attemptCount: 0 }, { ...claim, leaseToken: "bad" }]) {
    await assert.rejects(repository.recordAcknowledgement(invalid as SealDeliveryClaim, "ab".repeat(32)), InvalidSealDeliveryInputError);
  }
  for (const hash of ["", "AB".repeat(32), "a".repeat(63), `${"a".repeat(63)}\n`]) {
    await assert.rejects(repository.recordAcknowledgement(claim, hash), InvalidSealDeliveryInputError);
  }
});

test("SEAL failure diagnostics allow only selected class/code combinations, never raw or cross-class retry authority", () => {
  for (const errorCode of ["anchor_insufficient_funds", "anchoring_incomplete", "lock_unavailable", "chain_unavailable"]) {
    assert.equal(sealFailureDiagnosticSchema.safeParse({ kind: "documented-retry", errorCode }).success, true);
    assert.equal(sanitizeRecoveryErrorCode(errorCode), errorCode);
  }
  for (const errorCode of ["transport_failure", "response_transport_failure"]) {
    assert.equal(sealFailureDiagnosticSchema.safeParse({ kind: "transport-unknown", errorCode }).success, true);
  }
  assert.equal(sealFailureDiagnosticSchema.safeParse({ kind: "reconcile-required", errorCode: "seal_reconcile" }).success, true);
  for (const status of [401, 403, 404, 422, ...Array.from({ length: 100 }, (_, i) => 500 + i)]) {
    assert.equal(sealFailureDiagnosticSchema.safeParse({ kind: "operator-required", errorCode: `http_${status}` }).success, status !== 503);
  }
  for (const diagnostic of [
    { kind: "documented-retry", errorCode: "http_503" },
    { kind: "documented-retry", errorCode: "seal_reconcile" },
    { kind: "transport-unknown", errorCode: "seal_transport_failure" },
    { kind: "operator-required", errorCode: "http_503" },
    { kind: "operator-required", errorCode: "http_409" },
    { kind: "operator-required", errorCode: "http_500\n" },
    { kind: "operator-required", errorCode: "private_account_identifier" },
    { kind: "not-sent", errorCode: "seal_signing_failure" },
    { kind: "documented-retry", errorCode: "lock_unavailable", detail: "private body" },
  ]) assert.equal(sealFailureDiagnosticSchema.safeParse(diagnostic).success, false);
  for (const phase of ["claimed", "dispatching"]) {
    for (const errorCode of ["invalid_seal_target", "invalid_seal_clock", "invalid_seal_preparation", "seal_signing_failure", "seal_deadline_reached", "seal_credential_expired"]) {
      assert.equal(sealLocalFailureSchema.safeParse({ phase, errorCode }).success, true);
      assert.equal(sanitizeRecoveryErrorCode(errorCode), errorCode);
    }
  }
  assert.throws(() => parseRecoveryTarget({ kind: "seal", jobId: randomUUID() }), "diagnostics never grant recovery authority");
});

test("SEAL disposition methods reject malformed identity, phase and diagnostic before IO", async () => {
  const prisma = new Proxy({}, { get() { assert.fail("Unexpected database IO"); } }) as PrismaClient;
  const repository = createSealDeliveryRepository(prisma, { retryGapSeconds: 1 });
  const claim: SealDeliveryClaim = { commandId: randomUUID(), motionId: randomUUID(), type: "SEAL", attemptCount: 1, leaseToken: randomUUID(), leaseExpiresAt: new Date() };
  for (const bad of [null, {}, { kind: "documented-retry", errorCode: "http_503" }, { kind: "not-sent", errorCode: "seal_signing_failure" }]) {
    await assert.rejects(repository.recordFailure(claim, bad as SealFailureDiagnostic), InvalidSealDeliveryInputError);
  }
  for (const bad of [null, {}, { phase: "unresolved", errorCode: "seal_deadline_reached" }, { phase: "claimed", errorCode: "transport_failure" }, { phase: "claimed", errorCode: "seal_signing_failure", detail: "private" }]) {
    await assert.rejects(repository.finishLocalFailure(claim, bad as SealLocalFailure), InvalidSealDeliveryInputError);
  }
  await assert.rejects(repository.recordFailure({ ...claim, attemptCount: 0 }, { kind: "documented-retry", errorCode: "lock_unavailable" }), InvalidSealDeliveryInputError);
  await assert.rejects(repository.finishLocalFailure({ ...claim, leaseToken: "invalid" }, { phase: "claimed", errorCode: "seal_signing_failure" }), InvalidSealDeliveryInputError);
});
