import { randomUUID } from "node:crypto";
import type { Prisma } from "../../src/generated/prisma/client";

export type FixtureOutcome = "passed" | "failed" | "no_quorum";

/** SQL-storage fixture ONLY. Deliberately synthetic hashes/signature/block:
 * never use as verifier, provider, canonical-vector or activation evidence.
 * Caller owns the transaction. No guard suspension or immutable-row cleanup.
 */
export async function syntheticDecisionAggregateData(tx: Prisma.TransactionClient, motionId: string, outcome: FixtureOutcome = "passed"): Promise<Prisma.MotionDecisionAggregateUncheckedCreateInput> {
  const motion = await tx.motion.findUniqueOrThrow({ where: { id: motionId } });
  let snapshot = await tx.motionRosterSnapshot.findUnique({ where: { motionId } });
  if (!snapshot) {
    if (!motion.organizationId || !motion.createdByUserId) throw new Error("Synthetic snapshot requires an organization and actor");
    const unitId = randomUUID(), rosterId = randomUUID();
    await tx.unit.create({ data: { id: unitId, organizationId: motion.organizationId, number: unitId } });
    snapshot = await tx.motionRosterSnapshot.create({ data: { motionId, organizationId: motion.organizationId,
      passingThreshold: motion.passingThreshold!, quorumBasis: "HEADCOUNT", quorumThreshold: motion.quorumThreshold!, frozenAt: new Date() } });
    await tx.motionRosterUnit.create({ data: { id: rosterId, motionId, unitId, weight: "1.0000" } });
    await tx.motionRosterAuthorization.create({ data: { id: randomUUID(), rosterUnitId: rosterId, userId: motion.createdByUserId } });
    await tx.motionCommand.create({ data: { id: randomUUID(), motionId, type: "OPEN", createdAt: new Date() } });
  }
  const seal = await tx.motionCommand.create({ data: { id: randomUUID(), motionId, type: "SEAL", status: "DELIVERED",
    createdAt: new Date(), completedAt: new Date(), providerTxHash: "ab".repeat(32) } });
  return {
    motionId, sealCommandId: seal.id, outcome, tallyYes: outcome === "passed" ? "1.0000" : "0.0000",
    tallyNo: outcome === "failed" ? "1.0000" : "0.0000", quorumMet: outcome !== "no_quorum",
    sealedRoot: "11".repeat(32), anchoredTx: seal.providerTxHash!, sealedAt: "2026-10-29T10:00:00.123456789Z",
    decisionDigest: "22".repeat(32), signature: "33".repeat(65), preimageVersion: 1, rosterRoot: "44".repeat(32),
    passingThreshold: snapshot.passingThreshold.toFixed(4), quorumBasis: snapshot.quorumBasis,
    quorumThreshold: snapshot.quorumThreshold.toFixed(4), leafCount: outcome === "no_quorum" ? 0n : 1n,
    chainId: 31337, contractAddress: "0x" + "55".repeat(20), writerAddress: "0x" + "66".repeat(20),
    blockTag: "latest", blockNumber: "0xffffffffffffffff", blockHash: "0x" + "77".repeat(32),
    blockTimestamp: "0x6901dd00", verifiedAt: new Date("2026-10-29T10:01:00.123Z"),
  };
}

export async function syntheticDecisionAggregate(tx: Prisma.TransactionClient, motionId: string, outcome: FixtureOutcome = "passed") {
  return tx.motionDecisionAggregate.create({ data: await syntheticDecisionAggregateData(tx, motionId, outcome) });
}
