import { z } from "zod";

import type { PrismaClient } from "../../generated/prisma/client";
import { createScheduledCloseRepository } from "./close-enqueue";
import { createMotionDeliveryRepository } from "./delivery-repository";
import { createGovernanceRoutine } from "./governance-routine";
import { createOpenDeliveryService } from "./open-delivery";
import { createMotionsRepository } from "./repository";
import { createScheduledCloseService } from "./scheduled-close";
import { createScheduledOpenService } from "./scheduled-open";
import { createScheduledResultService } from "./scheduled-results";
import { createSealDeliveryService } from "./seal-delivery";
import { createSealDeliveryRepository } from "./seal-delivery-repository";
import { createVmsOpenClient } from "./vms-open-client";
import { createVmsSealClient } from "./vms-seal-client";

const integer = (min: number, max: number) => z.number().int().min(min).max(max);
const seconds = integer(1, 86_400), page = integer(1, 100);
// No deployment values/defaults, test seams, alternate endpoints, finality
// capability or activation flags. Parsing clones the caller's object.
const configuration = z.strictObject({
  vms: z.strictObject({
    baseUrl: z.string().min(1), privateKeyBase64: z.string().min(1),
    openTimeoutMs: integer(1, 239_999), sealTimeoutMs: integer(1, 239_999),
    tallyTimeoutMs: integer(1, 239_999),
  }),
  chain: z.strictObject({
    rpcUrl: z.string().min(1), chainId: z.union([z.literal(31337), z.literal(43113)]),
    contractAddress: z.string().min(1), writerAddress: z.string().min(1),
  }),
  proof: z.strictObject({ timeoutMs: integer(1, 120_000), maxResponseBytes: integer(256, 1_048_576) }),
  capacity: z.strictObject({
    prepareOpenBatch: page, openBatch: page, closePage: page, sealPage: page,
    resultsPage: page, maxFrozenUnits: integer(1, 100_000),
  }),
  delivery: z.strictObject({
    prepareOpenIntervalSeconds: seconds, openIntervalSeconds: seconds,
    openLeaseSeconds: seconds, openMaxBackoffSeconds: seconds,
    sealLeaseSeconds: seconds, sealMinimumRemainingSeconds: seconds, sealRetryGapSeconds: seconds,
  }),
  stopTimeoutMs: integer(1, 300_000),
});

type Logger = {
  info(fields: object, message: string): void;
  error(fields: object, message: string): void;
};

/** Inactive construction boundary, never imported by runtime wiring.
 * App supplies one trusted config and owns Prisma/logger. This factory owns all
 * five real children, clients and repositories and exposes no child/start/key.
 * Every child AND the parent are explicitly disabled; no enable option exists.
 * A future activation change needs review, deployed-profile and lifecycle tests.
 */
export function createInactiveGovernanceOwner(prisma: PrismaClient, input: unknown, logger: Logger) {
  try {
    const config = configuration.parse(input);
    const ownedLogger = { info: logger.info.bind(logger), error: logger.error.bind(logger) };
    const { vms, chain, proof, capacity, delivery, stopTimeoutMs } = config;
    const credential = { baseUrl: vms.baseUrl, privateKeyBase64: vms.privateKeyBase64 };
    const services = {
      prepareOpen: createScheduledOpenService({
        repository: createMotionsRepository(prisma), logger: ownedLogger, enabled: false,
        batchSize: capacity.prepareOpenBatch, intervalSeconds: delivery.prepareOpenIntervalSeconds, stopTimeoutMs,
      }),
      deliverOpen: createOpenDeliveryService({
        repository: createMotionDeliveryRepository(prisma),
        client: createVmsOpenClient({ ...credential, requestTimeoutMs: vms.openTimeoutMs }),
        logger: ownedLogger, enabled: false, batchSize: capacity.openBatch,
        intervalSeconds: delivery.openIntervalSeconds, leaseSeconds: delivery.openLeaseSeconds,
        maxBackoffSeconds: delivery.openMaxBackoffSeconds, stopTimeoutMs,
      }),
      prepareClose: createScheduledCloseService({
        repository: createScheduledCloseRepository(prisma), logger: ownedLogger, enabled: false,
        pageSize: capacity.closePage, stopTimeoutMs,
      }),
      deliverSeal: createSealDeliveryService({
        repository: createSealDeliveryRepository(prisma, { retryGapSeconds: delivery.sealRetryGapSeconds }),
        client: createVmsSealClient({ ...credential, requestTimeoutMs: vms.sealTimeoutMs }),
        logger: ownedLogger, enabled: false, pageSize: capacity.sealPage,
        leaseSeconds: delivery.sealLeaseSeconds, minimumRemainingSeconds: delivery.sealMinimumRemainingSeconds, stopTimeoutMs,
      }),
      finalizeResults: createScheduledResultService(prisma, {
        logger: ownedLogger, enabled: false, pageSize: capacity.resultsPage, stopTimeoutMs,
        flow: {
          tally: { ...credential, requestTimeoutMs: vms.tallyTimeoutMs },
          finalization: { verification: {
            trusted: { ...chain, fujiAcknowledgementsFinalized: false },
            requestTimeoutMs: proof.timeoutMs, maxResponseBytes: proof.maxResponseBytes,
            maxFrozenUnits: capacity.maxFrozenUnits,
          } },
        },
      }),
    };
    const routine = createGovernanceRoutine({ services, logger: ownedLogger, enabled: false, stopTimeoutMs });
    // Caller cannot replace a method or obtain a child timer/transport/credential.
    // The borrowed Prisma pool is never disconnected, including on stop.
    return Object.freeze({
      runOnce: () => routine.runOnce(),
      stop: () => routine.stop(),
      drain: () => routine.drain(),
    });
  } catch {
    // Zod/key/URL/driver errors can embed trusted inputs. Never propagate them.
    throw new Error("Invalid inactive governance configuration");
  }
}
