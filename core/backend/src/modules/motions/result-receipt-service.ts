import { z } from "zod";
import { decisionHex, scaledDecisionDecimal } from "./decision-crypto";
import { exactRatio, exactWeight, outcome, receiptProfileSchema, receiptSchema, verifyReceiptProof,
  type Receipt, type ReceiptProfile } from "./receipt-evidence";
import type { ReceiptTarget, ResultEvidence, ResultReceiptRepository, ResultTarget } from "./result-receipt-repository";
import type { VmsReceiptClient, VmsReceiptRead } from "./vms-receipt-client";

const terminal = { passed: "CLOSED_YES", failed: "CLOSED_NO", no_quorum: "CANCELLED_NO_QUORUM" } as const;
export const resultSchema = z.strictObject({
  motionId: z.uuid(),
  status: z.enum(["CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM"]),
  outcome,
  tallyYes: exactWeight,
  tallyNo: exactWeight,
  passingThreshold: exactRatio.refine((value) => value !== "0.0000"),
  quorumBasis: z.literal("headcount"),
  quorumThreshold: exactRatio,
  quorumMet: z.boolean(),
  eligibleUnitCount: z.int().min(1).max(100_000),
  eligibleWeight: exactWeight,
  ballotUnitCount: z.int().min(0).max(100_000),
  anchor: z.strictObject({ status: z.literal("withheld") }),
});

export const receiptUnitsSchema = z.strictObject({ unitIds: z.array(z.uuid()).max(100_000) });

type Failure = "access_refused" | "result_pending" | "no_result" | "no_receipt" | "result_unavailable" | "receipt_unavailable";
type Read<T> = { value: T } | { error: Failure };

type Finalized = {
  value: z.infer<typeof resultSchema>;
  aggregate: NonNullable<ResultEvidence["decisionAggregate"]>;
  units: NonNullable<ResultEvidence["rosterSnapshot"]>["units"];
};

function formatScaled(value: bigint): string {
  return `${value / 10_000n}.${String(value % 10_000n).padStart(4, "0")}`;
}

function finalized(row: ResultEvidence | null, unavailable: "result_unavailable" | "receipt_unavailable"): Finalized | { error: Failure } {
  if (!row) return { error: "access_refused" } as const;
  const a = row.decisionAggregate;
  if (!Object.values(terminal).some((status) => status === row.status)) {
    if (a) return { error: unavailable };
    return { error: row.status === "CANCELLED_BY_ADMIN" ? "no_result" : "result_pending" } as const;
  }
  const snapshot = row.rosterSnapshot;
  if (!a || !snapshot || snapshot.organizationId !== row.organizationId
    || snapshot.quorumBasis !== "HEADCOUNT" || a.quorumBasis !== "HEADCOUNT"
    || a.sealCommand.motionId !== row.id || a.sealCommand.type !== "SEAL"
    || a.sealCommand.status !== "DELIVERED" || a.sealCommand.providerTxHash !== a.anchoredTx
    || !decisionHex.safeParse(a.anchoredTx).success
    || !decisionHex.safeParse(a.decisionDigest).success
    || !decisionHex.safeParse(a.rosterRoot).success || !decisionHex.safeParse(a.sealedRoot).success
    || a.leafCount < 0n || a.leafCount > BigInt(snapshot.units.length)
    || snapshot.units.length > 100_000) return { error: unavailable };
  const decision = outcome.safeParse(a.outcome);
  if (!decision.success || terminal[decision.data] !== row.status
    || [a.tallyYes, a.tallyNo, a.passingThreshold, a.quorumThreshold].some((value) => value.length > 16_384)) {
    return { error: unavailable };
  }
  const passingThreshold = snapshot.passingThreshold.toFixed(4);
  const quorumThreshold = snapshot.quorumThreshold.toFixed(4);
  const passing = scaledDecisionDecimal(passingThreshold);
  const quorum = scaledDecisionDecimal(quorumThreshold);
  if (passing !== scaledDecisionDecimal(a.passingThreshold) || quorum !== scaledDecisionDecimal(a.quorumThreshold)) {
    return { error: unavailable };
  }

  let eligibleWeight = 0n;
  for (const unit of snapshot.units) {
    const weight = scaledDecisionDecimal(unit.weight.toFixed(4));
    if (weight === 0n) return { error: unavailable };
    eligibleWeight += weight;
  }
  const yes = scaledDecisionDecimal(a.tallyYes);
  const no = scaledDecisionDecimal(a.tallyNo);
  const total = yes + no;
  const quorumMet = a.leafCount * 10_000n >= quorum * BigInt(snapshot.units.length);
  const meetsThreshold = total > 0n && yes * 10_000n >= passing * total;
  const expectedOutcome = quorumMet ? (meetsThreshold ? "passed" : "failed") : "no_quorum";
  if (total > eligibleWeight || (a.leafCount === 0n) !== (total === 0n)
    || quorumMet !== a.quorumMet || decision.data !== expectedOutcome) return { error: unavailable };
  const projection = resultSchema.safeParse({
    motionId: row.id, status: row.status, outcome: decision.data,
    tallyYes: formatScaled(yes), tallyNo: formatScaled(no), quorumMet: a.quorumMet,
    passingThreshold, quorumBasis: "headcount", quorumThreshold,
    eligibleUnitCount: snapshot.units.length, ballotUnitCount: Number(a.leafCount),
    eligibleWeight: formatScaled(eligibleWeight),
    anchor: { status: "withheld" },
  });
  return projection.success ? { value: projection.data, aggregate: a, units: snapshot.units } : { error: unavailable };
}

function matchesProfile(a: NonNullable<ResultEvidence["decisionAggregate"]>, profile: ReceiptProfile) {
  return a.chainId === profile.chain_id && a.contractAddress === profile.contract
    && a.writerAddress === profile.writer && a.blockTag === (profile.chain_id === 43113 ? "finalized" : "latest");
}

export function createResultReceiptService({ repository, provider, trusted }: {
  repository: ResultReceiptRepository;
  provider: VmsReceiptClient;
  trusted: ReceiptProfile;
}) {
  const profile = receiptProfileSchema.parse({
    ...trusted,
    contract: trusted.contract.toLowerCase(),
    writer: trusted.writer.toLowerCase(),
  });
  return {
    async result(target: ResultTarget): Promise<Read<z.infer<typeof resultSchema>>> {
      const result = finalized(await repository.result(target), "result_unavailable");
      return "error" in result ? result : { value: result.value };
    },
    async receiptUnits(target: ResultTarget): Promise<Read<z.infer<typeof receiptUnitsSchema>>> {
      const discovery = await repository.receiptUnits(target);
      if (!discovery) return { error: "access_refused" };
      const result = finalized(discovery.row, "result_unavailable");
      return "error" in result ? result : { value: { unitIds: discovery.unitIds } };
    },
    async receipt(input: ReceiptTarget): Promise<Read<ReceiptProfile & { receipt: Receipt; anchored_tx: string }>> {
      const target = { ...input };
      const before = finalized(await repository.receipt(target), "receipt_unavailable");
      if ("error" in before) return before;
      if (!matchesProfile(before.aggregate, profile)) return { error: "receipt_unavailable" };
      let received: VmsReceiptRead;
      try {
        received = await provider.read({ motionId: target.motionId, unitId: target.unitId });
      } catch {
        received = { kind: "unavailable" };
      }
      // Each repository call completes its transaction before provider I/O.
      // Recheck even a missing ballot so erasure cannot disclose its absence.
      const after = finalized(await repository.receipt(target), "receipt_unavailable");
      if ("error" in after) return after;
      const a = after.aggregate;
      if (!matchesProfile(a, profile) || a.sealCommandId !== before.aggregate.sealCommandId
        || a.decisionDigest !== before.aggregate.decisionDigest || a.anchoredTx !== before.aggregate.anchoredTx) {
        return { error: "receipt_unavailable" };
      }
      if (received.kind === "missing") return { error: "no_receipt" };
      if (received.kind !== "receipt") return { error: "receipt_unavailable" };
      const parsed = receiptSchema.safeParse(received.receipt);
      if (!parsed.success) return { error: "receipt_unavailable" };
      const r = parsed.data;
      const unit = after.units.find((entry) => entry.unitId === target.unitId);
      if (!unit || r.motion_id !== target.motionId || r.unit_id !== target.unitId || r.weight !== unit.weight.toFixed(4)
        || BigInt(r.leaf_count) !== a.leafCount || r.sealed_root !== a.sealedRoot || r.roster_root !== a.rosterRoot
        || r.threshold !== after.value.passingThreshold || r.quorum_threshold !== after.value.quorumThreshold
        || r.tally_yes !== after.value.tallyYes || r.tally_no !== after.value.tallyNo || r.quorum_met !== a.quorumMet || r.outcome !== a.outcome
        || r.signed_decision.primitive !== a.decisionDigest || r.signed_decision.signature !== a.signature
        || r.signed_decision.preimage_version !== a.preimageVersion || !verifyReceiptProof(r, profile.writer)) {
        return { error: "receipt_unavailable" };
      }
      return { value: { receipt: r, anchored_tx: a.anchoredTx, ...profile } };
    },
  };
}
