import type { createOpenDeliveryService } from "./open-delivery";
import type { createScheduledCloseService } from "./scheduled-close";
import type { createScheduledOpenService } from "./scheduled-open";
import type { createSealDeliveryService } from "./seal-delivery";

import type { createScheduledResultService } from "./scheduled-results";

type Pass<T> = Pick<T, Extract<keyof T, "runOnce" | "stop">>;
interface Services {
  prepareOpen: Pass<ReturnType<typeof createScheduledOpenService>>;
  deliverOpen: Pass<ReturnType<typeof createOpenDeliveryService>>;
  prepareClose: Pass<ReturnType<typeof createScheduledCloseService>>;
  deliverSeal: Pass<ReturnType<typeof createSealDeliveryService>>;
  finalizeResults: Pass<ReturnType<typeof createScheduledResultService>>;
}
type Phase = keyof Services;
type PhaseResult<K extends Phase> =
  | { kind: "completed"; summary: Awaited<ReturnType<Services[K]["runOnce"]>> }
  | { kind: "failed" }
  | { kind: "not-run" };
export type GovernanceRoutineSummary = { [K in Phase]: PhaseResult<K> };
export type GovernanceStopResult = "drained" | "incomplete" | "timed-out";
const phases = ["prepareOpen", "deliverOpen", "prepareClose", "deliverSeal", "finalizeResults"] as const;
const empty = (): GovernanceRoutineSummary => ({
  prepareOpen: { kind: "not-run" }, deliverOpen: { kind: "not-run" },
  prepareClose: { kind: "not-run" }, deliverSeal: { kind: "not-run" }, finalizeResults: { kind: "not-run" },
});

/** Manual, disabled-by-default composition of existing bounded components.
 * Own these component instances exclusively: never also start their timers or
 * invoke their passes separately. No entrypoint/config/public route is wired.
 * Result finalization is a separate phase; SEAL acknowledgement is not a result.
 */
export function createGovernanceRoutine({
  services, logger, enabled = false, stopTimeoutMs,
}: {
  services: Services;
  logger: { error(fields: object, message: string): void };
  enabled?: boolean;
  stopTimeoutMs: number;
}) {
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(stopTimeoutMs)
    || stopTimeoutMs < 1 || stopTimeoutMs > 300_000) throw new Error("Invalid governance routine bounds");
  // Capture dependencies before the first await. Never let caller mutation swap
  // a component between execution and shutdown.
  const owned = { ...services };
  let stopped = false;
  let running: Promise<GovernanceRoutineSummary> | undefined;
  let stopping: Promise<GovernanceStopResult> | undefined;

  async function phase<K extends Phase>(name: K): Promise<PhaseResult<K>> {
    if (stopped) return { kind: "not-run" };
    try {
      const summary = await owned[name].runOnce();
      return { kind: "completed", summary } as PhaseResult<K>;
    } catch {
      try { logger.error({ phase: name, errorCode: "governance_phase_failed" }, "Governance phase failed; durable work retained"); }
      catch { /* Logging cannot prevent other independent phases from progressing. */ }
      return { kind: "failed" };
    }
  }

  function runOnce(): Promise<GovernanceRoutineSummary> {
    if (!enabled || stopped) return Promise.resolve(empty());
    if (running !== undefined) return running;
    const current = Promise.resolve().then(async () => ({
      prepareOpen: await phase("prepareOpen"),
      deliverOpen: await phase("deliverOpen"),
      prepareClose: await phase("prepareClose"),
      deliverSeal: await phase("deliverSeal"),
      finalizeResults: await phase("finalizeResults"),
    })).finally(() => { if (running === current) running = undefined; });
    running = current;
    return current;
  }

  return {
    runOnce,
    stop(): Promise<GovernanceStopResult> {
      stopped = true;
      if (stopping !== undefined) return stopping;
      // Publish the drain promise before signalling children: a child may
      // synchronously re-enter stop().
      const drain = Promise.withResolvers<GovernanceStopResult>();
      stopping = drain.promise;
      // Signal ALL owned components, including when a preceding stop rejects.
      // Child and parent wait bounds are not evidence of remote cancellation.
      const children = phases.map((name) => {
        // Signal immediately: an already queued HTTP/RPC continuation must see
        // shutdown before it can admit the next stage. Still signal every child.
        try { return Promise.resolve(owned[name].stop()); }
        catch (error) { return Promise.reject(error); }
      });
      const completion = Promise.allSettled([...children, running]).then((results) => {
        if (results.some((result) => result.status === "rejected")) return "incomplete" as const;
        if (results.some((result) => result.status === "fulfilled" && result.value === "timed-out")) return "timed-out" as const;
        return "drained" as const;
      });
      void (async () => {
        let timer: NodeJS.Timeout | undefined;
        try {
          return await Promise.race([
            completion,
            new Promise<"timed-out">((resolve) => { timer = setTimeout(() => resolve("timed-out"), stopTimeoutMs); }),
          ]);
        } finally { if (timer !== undefined) clearTimeout(timer); }
      })().then(drain.resolve, drain.reject);
      return stopping;
    },
  };
}
