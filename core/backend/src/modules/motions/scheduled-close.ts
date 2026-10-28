import { z } from "zod";

import { UserLifecycleTimeoutError } from "../auth/user-lifecycle";
import type { createScheduledCloseRepository } from "./close-enqueue";

type Repository = Pick<ReturnType<typeof createScheduledCloseRepository>,
  "listDueCloseCandidates" | "prepareScheduledClose">;

export interface ScheduledCloseSummary {
  scanned: number;
  created: number;
  existing: number;
  notReady: number;
  operatorRequired: number;
  failed: number;
}

const empty = (): ScheduledCloseSummary => ({
  scanned: 0, created: 0, existing: 0, notReady: 0, operatorRequired: 0, failed: 0,
});
const idSchema = z.uuid().transform((id) => id.toLowerCase());

/** Inactive, manual close discovery/preparation. The repository alone decides
 * eligibility under locks using native DB time and immutable OPEN evidence.
 * No HTTP, timer, runtime registration, cancellation or result finalization.
 */
export function createScheduledCloseService({
  repository, logger, enabled = false, pageSize, stopTimeoutMs,
}: {
  repository: Repository;
  logger: { info(fields: object, message: string): void; error(fields: object, message: string): void };
  enabled?: boolean;
  pageSize: number;
  stopTimeoutMs: number;
}) {
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
    || !Number.isSafeInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 300_000) {
    throw new Error("Invalid scheduled close capacity");
  }
  let stopped = false;
  let after: string | undefined;
  let running: Promise<ScheduledCloseSummary> | undefined;

  async function pass(): Promise<ScheduledCloseSummary> {
    const summary = empty();
    if (stopped) return summary;
    const rows = await repository.listDueCloseCandidates(pageSize, after);
    if (!Array.isArray(rows) || rows.length > pageSize) throw new Error("Invalid scheduled close page");
    // Snapshot and validate the entire page before invoking a writer. A mutable,
    // duplicate or backwards discovery result must not silently skip targets.
    const targets = rows.map((row) => idSchema.parse(row));
    let previous = after;
    for (const target of targets) {
      if (previous !== undefined && target <= previous) throw new Error("Invalid scheduled close ordering");
      previous = target;
    }
    let completePage = true;
    for (const motionId of targets) {
      if (stopped) { completePage = false; break; }
      summary.scanned++;
      // Refused, invalid and busy rows must not starve later UUIDs. Advance
      // before awaiting the writer, and wrap only after a complete short page.
      after = motionId;
      try {
        const result = await repository.prepareScheduledClose(motionId);
        switch (result.kind) {
          case "created": summary.created++; break;
          case "existing": summary.existing++; break;
          case "not-ready": summary.notReady++; break;
          case "operator-required":
            summary.operatorRequired++;
            try { logger.error({ motionId, errorCode: result.errorCode }, "Scheduled close requires operator review; no SEAL enqueued"); }
            catch { /* Diagnostics cannot change a repository disposition. */ }
            break;
          default: throw new Error("Invalid scheduled close result");
        }
      } catch (error) {
        summary.failed++;
        try {
          logger.error({ motionId, errorCode: error instanceof UserLifecycleTimeoutError
            ? "close_preparation_busy" : "close_preparation_failed" }, "Scheduled close preparation failed");
        } catch { /* Diagnostics must not block later due motions. */ }
      }
    }
    if (completePage && targets.length < pageSize) after = undefined;
    if (summary.scanned > 0) {
      try { logger.info({ ...summary }, "Scheduled close preparation completed; no result finalized"); }
      catch { /* Reporting is not a database outcome. */ }
    }
    return summary;
  }

  function runOnce(): Promise<ScheduledCloseSummary> {
    if (!enabled || stopped) return Promise.resolve(empty());
    if (running !== undefined) return running;
    const current = Promise.resolve().then(pass).finally(() => {
      if (running === current) running = undefined;
    });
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
        return await Promise.race([
          running.then(() => "drained" as const, () => "drained" as const),
          new Promise<"timed-out">((resolve) => {
            timer = setTimeout(() => resolve("timed-out"), stopTimeoutMs);
          }),
        ]);
      } finally { if (timer !== undefined) clearTimeout(timer); }
    },
  };
}
