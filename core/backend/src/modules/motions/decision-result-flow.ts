import type { PrismaClient } from "../../generated/prisma/client";
import { createDecisionFinalization } from "./decision-finalization";
import { createVmsTallyClient } from "./vms-tally-client";

/** Inactive one-motion composition. Trusted internal configuration only.
 * No timer, discovery, automatic retry, public route or runtime registration.
 * Each factory constructs the real transport and capability-owning writer.
 */
export function createDecisionResultFlow(prisma: PrismaClient, options: {
  tally: Parameters<typeof createVmsTallyClient>[0];
  finalization: Parameters<typeof createDecisionFinalization>[1];
}) {
  const client = createVmsTallyClient(options.tally);
  const writer = createDecisionFinalization(prisma, options.finalization);
  return {
    async runOnce(motionId: unknown, signal?: AbortSignal) {
      if (signal?.aborted) return { kind: "stopped" as const };
      const captured = await writer.capture(motionId);
      if (captured.kind !== "captured") return captured;
      if (signal?.aborted) return { kind: "stopped" as const };
      const context = writer.inspectCapture(captured.handle);
      // Count immutable DISTINCT frozen units, not accounts or provider metadata.
      // capture() has committed: no DB transaction spans HTTP or chain proof.
      const observed = await client.read({ motionId: context.motionId, frozenUnitCount: context.units.length });
      if (signal?.aborted) return { kind: "stopped" as const };
      if (observed.kind !== "parsed") return observed;
      const verified = await writer.verify(captured.handle, observed.tally);
      if (signal?.aborted) return { kind: "stopped" as const };
      if (verified.kind !== "verified") return verified;
      // Persistence errors propagate; never turn a SQL failure into HTTP retry.
      return writer.commit(verified.handle);
    },
  };
}
