import type { PrismaClient } from "../../generated/prisma/client";
import type { DecisionChainResult } from "./decision-chain";
import { createDecisionResultFlow } from "./decision-result-flow";

const empty = () => ({ scanned: 0, stored: 0, replay: 0, alreadyFinalized: 0, pending: 0, unavailable: 0, rejected: 0, operator: 0, stopped: 0, failed: 0 });
const retryLogIntervalMs = 60_000;
type RetryReason = Extract<DecisionChainResult, { kind: "pending" | "unavailable" }>["errorCode"];

/** Manual bounded result pass. Discovery is not authority: the actual flow owns
 * capture, transport, verification and fenced writes. No timer or registration.
 */
export function createScheduledResultService(prisma: PrismaClient, options: {
  flow: Parameters<typeof createDecisionResultFlow>[1]; enabled?: boolean;
  pageSize: number; stopTimeoutMs: number;
  logger: { info(fields: object, message: string): void; error(fields: object, message: string): void };
  monotonicNow?: () => number;
}) {
  const { enabled = false, pageSize, stopTimeoutMs, logger, monotonicNow = () => performance.now() } = options;
  if (typeof enabled !== "boolean" || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
    || !Number.isSafeInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 300_000) throw new Error("Invalid result pass bounds");
  const flow = createDecisionResultFlow(prisma, options.flow), stop = new AbortController();
  let after: string | undefined, running: Promise<ReturnType<typeof empty>> | undefined;
  const retryLogExpiry = new Map<string, number>();

  function logFailure(motionId: string, errorCode: string) {
    try { logger.error({ motionId, errorCode }, "Result pass requires operator review"); } catch { /* Keep progressing. */ }
  }

  function logRetry(motionId: string, errorCode: RetryReason) {
    const now = monotonicNow();
    // Expiries follow insertion order. Suppressed diagnostics do not extend the window.
    for (const [key, expiry] of retryLogExpiry) {
      if (expiry > now) break;
      retryLogExpiry.delete(key);
    }
    const key = `${motionId}:${errorCode}`;
    if (retryLogExpiry.has(key)) return;
    retryLogExpiry.set(key, now + retryLogIntervalMs);
    try { logger.info({ motionId, errorCode }, "Result verification will be retried"); } catch { /* Keep progressing. */ }
  }

  async function pass() {
    const summary = empty();
    if (stop.signal.aborted) return summary;
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT m.id FROM motions m
      WHERE m.status='SEAL_IN_PROGRESS' AND m.closes_at<=clock_timestamp()
        AND EXISTS(SELECT 1 FROM motion_commands c WHERE c.motion_id=m.id AND c.type='seal' AND c.status='delivered')
        AND (${after ?? null}::uuid IS NULL OR m.id>${after ?? null}::uuid)
      ORDER BY m.id LIMIT ${pageSize}
    `;
    for (const row of rows) {
      if (stop.signal.aborted) break;
      after = row.id; summary.scanned++;
      try {
        const result = await flow.runOnce(row.id, stop.signal);
        switch (result.kind) {
          case "already-finalized": summary.alreadyFinalized++; break;
          case "stored": summary.stored++; break;
          case "replay": summary.replay++; break;
          case "pending": summary.pending++; logRetry(row.id, result.errorCode); break;
          case "unavailable": summary.unavailable++; logRetry(row.id, result.errorCode); break;
          case "rejected": summary.rejected++; logFailure(row.id, result.errorCode); break;
          case "operator": summary.operator++; logFailure(row.id, result.errorCode); break;
          case "stopped": summary.stopped++; break;
        }
      } catch {
        summary.failed++;
        logFailure(row.id, "result_pass_failed");
      }
    }
    if (!stop.signal.aborted && rows.length < pageSize) after = undefined;
    return summary;
  }
  return {
    runOnce() {
      if (!enabled || stop.signal.aborted) return Promise.resolve(empty());
      if (running) return running;
      const current = Promise.resolve().then(pass).finally(() => { if (running === current) running = undefined; });
      running = current; return current;
    },
    async stop(): Promise<"drained" | "timed-out"> {
      stop.abort();
      if (!running) return "drained";
      let timer: NodeJS.Timeout | undefined;
      try { return await Promise.race([running.then(() => "drained" as const, () => "drained" as const), new Promise<"timed-out">(resolve => { timer=setTimeout(()=>resolve("timed-out"),stopTimeoutMs); })]); }
      finally { if(timer) clearTimeout(timer); }
    },
  };
}
