import { z } from "zod";

import { USER_LIFECYCLE_TRANSACTION_OPTIONS } from "../auth/user-lifecycle";
import { toSealDeliveryDiagnostic } from "./seal-delivery-diagnostics";
import { sealFailureDiagnosticSchema, sealLocalFailureSchema } from "./seal-delivery-disposition";
import type { createSealDeliveryRepository, SealDeliveryClaim } from "./seal-delivery-repository";
import type { SealNotSent, SealObservation, SealPreparation, VmsSealClient } from "./vms-seal-client";

type Repository = Pick<ReturnType<typeof createSealDeliveryRepository>,
  "listPendingCandidates" | "tryClaim" | "beginDispatch" | "recordAcknowledgement" | "recordFailure" | "finishLocalFailure">;
export interface SealDeliverySummary {
  scanned: number; claimed: number; skipped: number; dispatchRefused: number;
  acknowledged: number; retryScheduled: number; held: number; localDelayed: number;
  notApplied: number; interruptedBeforeSend: number;
}
const empty = (): SealDeliverySummary => ({ scanned: 0, claimed: 0, skipped: 0, dispatchRefused: 0,
  acknowledged: 0, retryScheduled: 0, held: 0, localDelayed: 0, notApplied: 0, interruptedBeforeSend: 0 });
const id = z.uuid().transform((value) => value.toLowerCase());
const targetSchema = z.strictObject({ commandId: id, motionId: id });
const claimSchema = targetSchema.extend({ type: z.literal("SEAL"), leaseToken: id,
  attemptCount: z.number().int().min(1).max(2_147_483_647), leaseExpiresAt: z.date() });

export class InvalidSealOrchestrationInputError extends Error {
  constructor() { super("Invalid SEAL orchestration input"); this.name = "InvalidSealOrchestrationInputError"; }
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidSealOrchestrationInputError();
  return result.data;
}

/** Inactive manual orchestration. No scheduler/start method, runtime importer,
 * signing registration, deployed settings, recovery or result finalization.
 */
export function createSealDeliveryService({ repository, client, logger, enabled = false,
  pageSize, leaseSeconds, minimumRemainingSeconds, stopTimeoutMs,
}: {
  repository: Repository; client: VmsSealClient;
  logger: { info(fields: object, message: string): void; error(fields: object, message: string): void };
  enabled?: boolean;
  pageSize: number; leaseSeconds: number; minimumRemainingSeconds: number; stopTimeoutMs: number;
}) {
  const seconds = (n: number) => Number.isSafeInteger(n) && n >= 1 && n <= 86_400;
  // This checks a component floor, not a VMS route bound. The fixed caller-
  // supplied allowance still needs reviewed C04 measurements and generous margin.
  const completionFloorMs = client.requestTimeoutMs + USER_LIFECYCLE_TRANSACTION_OPTIONS.maxWait
    + USER_LIFECYCLE_TRANSACTION_OPTIONS.timeout;
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
    || !seconds(leaseSeconds) || !seconds(minimumRemainingSeconds) || leaseSeconds <= minimumRemainingSeconds
    || !Number.isSafeInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 300_000
    || !Number.isSafeInteger(client.requestTimeoutMs) || client.requestTimeoutMs < 1 || client.requestTimeoutMs >= 240_000
    || minimumRemainingSeconds * 1_000 <= completionFloorMs) throw new InvalidSealOrchestrationInputError();

  let stopped = false, after: string | undefined;
  let running: Promise<SealDeliverySummary> | undefined;

  async function local(claim: SealDeliveryClaim, phase: "claimed" | "dispatching", observation: SealNotSent, summary: SealDeliverySummary) {
    const diagnostic = toSealDeliveryDiagnostic(observation);
    if (diagnostic.kind !== "not-sent") throw new InvalidSealOrchestrationInputError();
    const failure = parse(sealLocalFailureSchema, { phase, errorCode: diagnostic.errorCode });
    const completion = await repository.finishLocalFailure(claim, failure);
    if (completion.applied) summary.localDelayed++;
    else summary.notApplied++;
  }

  async function pass(): Promise<SealDeliverySummary> {
    const summary = empty();
    if (stopped) return summary;
    const rows = await repository.listPendingCandidates(pageSize, after);
    if (!Array.isArray(rows) || rows.length > pageSize) throw new InvalidSealOrchestrationInputError();
    // Capture the whole bounded page before awaiting any per-item dependency.
    const targets = rows.map((row) => Object.freeze(parse(targetSchema, row)));
    let previous = after;
    for (const target of targets) {
      if (previous !== undefined && target.commandId <= previous) throw new InvalidSealOrchestrationInputError();
      previous = target.commandId;
    }
    let completePage = true;
    for (const target of targets) {
      if (stopped) { completePage = false; break; }
      summary.scanned++;
      // Advance even when a busy/invalid candidate refuses or persistence throws;
      // later UUIDs can progress on the next pass. Failed work remains durable.
      after = target.commandId;
      const found = await repository.tryClaim(target, leaseSeconds);
      if (found === null) { summary.skipped++; continue; }
      const claim = Object.freeze(parse(claimSchema, found));
      if (claim.commandId !== target.commandId || claim.motionId !== target.motionId) throw new InvalidSealOrchestrationInputError();
      summary.claimed++;
      if (stopped) { summary.interruptedBeforeSend++; completePage = false; break; }
      let preparation: SealPreparation;
      try { preparation = await client.prepare(claim.motionId); }
      catch { preparation = { kind: "not-sent", errorCode: "invalid_seal_preparation" }; }
      if (preparation.kind === "not-sent") {
        await local(claim, "claimed", preparation, summary);
        continue;
      }
      const request = preparation.request;
      if (stopped) { summary.interruptedBeforeSend++; completePage = false; break; }
      if (!await repository.beginDispatch(claim, minimumRemainingSeconds)) { summary.dispatchRefused++; continue; }
      if (stopped) { summary.interruptedBeforeSend++; completePage = false; break; }
      let observation: SealObservation;
      // Catch only the client's send, never a repository failure. A throw here
      // may follow fetch entry and must conservatively retain unknown effect.
      try { observation = await client.send(request); }
      catch { observation = { kind: "transport-unknown", errorCode: "seal_transport_failure" }; }
      if (observation.kind === "anchor-receipt") {
        const completion = await repository.recordAcknowledgement(claim, observation.txHash);
        if (completion.applied && completion.kind === "recorded") summary.acknowledged++;
        else if (completion.applied && completion.kind === "conflict") summary.held++;
        else summary.notApplied++;
      } else if (observation.kind === "not-sent") {
        await local(claim, "dispatching", observation, summary);
      } else {
        const diagnostic = parse(sealFailureDiagnosticSchema, toSealDeliveryDiagnostic(observation));
        const completion = await repository.recordFailure(claim, diagnostic);
        if (!completion.applied) summary.notApplied++;
        else if (diagnostic.kind === "documented-retry" || diagnostic.kind === "transport-unknown") summary.retryScheduled++;
        else summary.held++;
      }
      // Each observation is persisted before even attempting the next claim.
    }
    if (completePage && targets.length < pageSize) after = undefined;
    if (summary.scanned > 0) logger.info({ ...summary }, "SEAL delivery pass completed; acknowledgements are not final results");
    return summary;
  }

  function runOnce(): Promise<SealDeliverySummary> {
    if (!enabled || stopped) return Promise.resolve(empty());
    if (running !== undefined) return running;
    // Assign before dependencies run, including reentrant manual calls.
    const current = Promise.resolve().then(pass).catch((error: unknown) => {
      try { logger.error({ errorCode: "seal_delivery_pass_failed" }, "SEAL delivery pass failed; durable work retained"); }
      catch { /* Logging cannot replace the original persistence failure. */ }
      throw error;
    }).finally(() => { if (running === current) running = undefined; });
    running = current;
    return current;
  }
  return {
    runOnce,
    async stop(): Promise<"idle" | "drained" | "timed-out"> {
      stopped = true;
      if (running === undefined) return "idle";
      let timer: NodeJS.Timeout | undefined;
      try {
        const outcome = await Promise.race([
          running.then(() => "drained" as const, () => "drained" as const),
          new Promise<"timed-out">((resolve) => { timer = setTimeout(() => resolve("timed-out"), stopTimeoutMs); }),
        ]);
        if (outcome === "timed-out") logger.info({ stopTimeoutMs }, "SEAL shutdown wait elapsed; not proof of remote cancellation");
        return outcome;
      } finally { if (timer !== undefined) clearTimeout(timer); }
    },
  };
}
