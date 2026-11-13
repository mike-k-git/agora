import { performance } from "node:perf_hooks";
import { createPublicKey } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AuthService } from "../auth/service";
import type { UserLifecycleTimeouts } from "../auth/user-lifecycle";
import { createBallotActionService } from "./ballot-action";
import { createBallotAuthorizationRepository } from "./ballot-authorization";
import { motionBallotRoutes } from "./ballot-routes";
import { createScheduledCloseRepository } from "./close-enqueue";
import { createMotionDeliveryRepository } from "./delivery-repository";
import { createGovernanceRoutine } from "./governance-routine";
import { createOpenDeliveryService } from "./open-delivery";
import { createMotionsRepository } from "./repository";
import { createResultReceiptRepository } from "./result-receipt-repository";
import { motionResultReceiptRoutes } from "./result-receipt-routes";
import { createResultReceiptService } from "./result-receipt-service";
import { createScheduledCloseService } from "./scheduled-close";
import { createScheduledOpenService } from "./scheduled-open";
import { createScheduledResultService } from "./scheduled-results";
import { createSealDeliveryService } from "./seal-delivery";
import { createSealDeliveryRepository } from "./seal-delivery-repository";
import { createVmsBallotClient } from "./vms-ballot-client";
import { createVmsOpenClient } from "./vms-open-client";
import { createVmsReceiptClient } from "./vms-receipt-client";
import { createVmsSealClient } from "./vms-seal-client";
import { createVmsUserTokenSigner } from "./vms-user-token";

const integer = (min: number, max: number) => z.number().int().min(min).max(max);
const seconds = integer(1, 86_400), page = integer(1, 100), request = integer(1, 239_999);
// Application profile only. No endpoints/keys, finality capability, clock/fetch
// seams, child handles or defaults. Deployment values require owner agreement.
const profileSchema = z.strictObject({
  cadenceMs: integer(1, 86_400_000), stopTimeoutMs: integer(1, 300_000),
  timeouts: z.strictObject({ openMs: request, sealMs: request, tallyMs: request, ballotMs: request, receiptMs: request }),
  chain: z.strictObject({ chainId: z.union([z.literal(31337), z.literal(43113)]),
    contractAddress: z.string().min(1), writerAddress: z.string().min(1) }),
  proof: z.strictObject({ timeoutMs: integer(1, 120_000), maxResponseBytes: integer(256, 1_048_576) }),
  capacity: z.strictObject({ prepareOpenBatch: page, openBatch: page, closePage: page, sealPage: page,
    resultsPage: page, maxFrozenUnits: integer(1, 100_000) }),
  delivery: z.strictObject({ openLeaseSeconds: seconds, openMaxBackoffSeconds: seconds,
    sealLeaseSeconds: seconds, sealMinimumRemainingSeconds: seconds, sealRetryGapSeconds: seconds }),
});

export interface VotingApplicationInput {
  enabled: boolean;
  profileJson?: string;
  vmsUrl?: string;
  rpcUrl?: string;
  serviceKeyBase64?: string;
  userKeyBase64?: string;
  lifecycleTimeouts: UserLifecycleTimeouts;
}

/** One opt-in application composition. Construction validates/owns all clients
 * and registers the accepted HTTP adapters, but starts no timer, SQL or network.
 * Only the application lifecycle calls start/stop/drain. Never start children.
 */
export function createVotingApplication(app: FastifyInstance, auth: AuthService, prisma: PrismaClient, input: VotingApplicationInput) {
  if (input.enabled === false) return undefined;
  try {
    if (input.enabled !== true || !input.profileJson || !input.vmsUrl || !input.rpcUrl
      || !input.serviceKeyBase64 || !input.userKeyBase64) throw new Error();
    const profile = profileSchema.parse(JSON.parse(input.profileJson));
    const publicKey = (key: string) => createPublicKey({ key: Buffer.from(key, "base64"), format: "pem" })
      .export({ type: "spki", format: "der" });
    if (publicKey(input.serviceKeyBase64).equals(publicKey(input.userKeyBase64))) throw new Error();
    let admitted = false, started = false, stopped = false;
    // Capture dependencies: neither caller mutation nor later env changes can
    // redirect the shared deployment or replace its transport after startup.
    const send = globalThis.fetch;
    const gatedFetch: typeof fetch = (url, init) => {
      if (!admitted) return Promise.reject(new Error("Voting admission is closed"));
      return send(url, init);
    };
    const credentials = { baseUrl: input.vmsUrl, privateKeyBase64: input.serviceKeyBase64, fetch: gatedFetch };
    const { capacity, delivery, timeouts, proof, chain, cadenceMs, stopTimeoutMs } = profile;
    const lifecycleTimeouts = { ...input.lifecycleTimeouts };
    const logger = { info: app.log.info.bind(app.log), error: app.log.error.bind(app.log) };
    async function timed<T extends { kind: string }>(operation: string, motionId: string | undefined, run: () => Promise<T>): Promise<T> {
      const began = performance.now(); let outcome = "local_failure";
      try { const result = await run(); outcome = result.kind; return result; }
      finally {
        try { logger.info({ operation, motionId, elapsedMs: Math.round((performance.now() - began) * 100) / 100, outcome },
          "Voting provider operation settled"); }
        catch { /* Diagnostics must not change an admitted write's outcome. */ }
      }
    }
    const openClient = createVmsOpenClient({ ...credentials, requestTimeoutMs: timeouts.openMs });
    const sealClient = createVmsSealClient({ ...credentials, requestTimeoutMs: timeouts.sealMs });
    const sealTargets = new WeakMap<object, string>();
    const routine = createGovernanceRoutine({ enabled: true, stopTimeoutMs, logger, services: {
      prepareOpen: createScheduledOpenService({ repository: createMotionsRepository(prisma, { lifecycleTimeouts }),
        logger, enabled: true, batchSize: capacity.prepareOpenBatch, stopTimeoutMs }),
      deliverOpen: createOpenDeliveryService({ repository: createMotionDeliveryRepository(prisma),
        client: { requestTimeoutMs: openClient.requestTimeoutMs,
          open: (snapshot) => timed("open", snapshot.motionId, () => openClient.open(snapshot)) },
        logger, enabled: true, batchSize: capacity.openBatch, leaseSeconds: delivery.openLeaseSeconds,
        maxBackoffSeconds: delivery.openMaxBackoffSeconds, stopTimeoutMs }),
      prepareClose: createScheduledCloseService({ repository: createScheduledCloseRepository(prisma, { lifecycleTimeouts }),
        logger, enabled: true, pageSize: capacity.closePage, stopTimeoutMs }),
      deliverSeal: createSealDeliveryService({ repository: createSealDeliveryRepository(prisma, {
        lifecycleTimeouts, retryGapSeconds: delivery.sealRetryGapSeconds }),
        client: { requestTimeoutMs: sealClient.requestTimeoutMs,
          async prepare(motionId) {
            const result = await timed("seal_prepare", motionId, () => sealClient.prepare(motionId));
            if (result.kind === "prepared") sealTargets.set(result.request, motionId);
            return result;
          },
          send(request) {
            const motionId = sealTargets.get(request); sealTargets.delete(request);
            return timed("seal", motionId, () => sealClient.send(request));
          } },
        logger, enabled: true, pageSize: capacity.sealPage, leaseSeconds: delivery.sealLeaseSeconds,
        minimumRemainingSeconds: delivery.sealMinimumRemainingSeconds, stopTimeoutMs }),
      finalizeResults: createScheduledResultService(prisma, { logger, enabled: true, pageSize: capacity.resultsPage, stopTimeoutMs,
        flow: { tally: { ...credentials, requestTimeoutMs: timeouts.tallyMs }, finalization: { lifecycleTimeouts, verification: {
          trusted: { ...chain, rpcUrl: input.rpcUrl, fujiAcknowledgementsFinalized: false },
          requestTimeoutMs: proof.timeoutMs, maxResponseBytes: proof.maxResponseBytes,
          maxFrozenUnits: capacity.maxFrozenUnits, fetch: gatedFetch,
        } } } }),
    } });
    const client = createVmsBallotClient({ baseUrl: input.vmsUrl, requestTimeoutMs: timeouts.ballotMs, fetch: gatedFetch });
    const authorization = createBallotAuthorizationRepository(prisma, { lifecycleTimeouts });
    const ballots = createBallotActionService({
      client: { requestTimeoutMs: client.requestTimeoutMs,
        cast: (target) => admitted ? client.cast(target) : Promise.resolve({ kind: "operator", errorCode: "ballot_stopping" }),
        withdraw: (target) => admitted ? client.withdraw(target) : Promise.resolve({ kind: "operator", errorCode: "ballot_stopping" }),
      },
      signer: createVmsUserTokenSigner({ privateKeyBase64: input.userKeyBase64 }),
      async authorize(target) {
        if (!admitted) throw new Error("Voting admission is closed");
        const result = await authorization.authorize(target);
        if (!admitted) throw new Error("Voting admission is closed");
        return result;
      },
    });
    const reads = createResultReceiptService({ repository: createResultReceiptRepository(prisma, { lifecycleTimeouts }),
      provider: createVmsReceiptClient({ ...credentials, requestTimeoutMs: timeouts.receiptMs }),
      trusted: { chain_id: chain.chainId, contract: chain.contractAddress, writer: chain.writerAddress } });
    app.register(motionBallotRoutes, { auth, ballots: {
      act: (target) => admitted ? ballots.act(target) : Promise.resolve({ kind: "operator" as const, errorCode: "ballot_stopping" }),
    } });
    app.register(motionResultReceiptRoutes, { auth, reads: {
      result: (target) => admitted ? reads.result(target) : Promise.resolve({ error: "result_unavailable" as const }),
      receiptUnits: (target) => admitted ? reads.receiptUnits(target) : Promise.resolve({ error: "result_unavailable" as const }),
      receipt: (target) => admitted ? reads.receipt(target) : Promise.resolve({ error: "receipt_unavailable" as const }),
    } });
    return Object.freeze({
      start() {
        if (started || stopped) return;
        started = true; admitted = true;
        routine.start(cadenceMs);
      },
      stop() { stopped = true; admitted = false; return routine.stop(); },
      drain() { stopped = true; admitted = false; return routine.drain(); },
    });
  } catch {
    // JSON/Zod/key/URL errors may contain credentials or profile values.
    throw new Error("Invalid Core voting configuration");
  }
}
