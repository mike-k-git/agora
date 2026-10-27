import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PrismaClient } from "../../src/generated/prisma/client";
import { createSealDeliveryRepository, InvalidSealDeliveryInputError, type SealDeliveryClaim } from "../../src/modules/motions/seal-delivery-repository";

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
