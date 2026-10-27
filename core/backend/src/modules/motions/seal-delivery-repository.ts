import { randomUUID } from "node:crypto";
import { z } from "zod";

import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  configureUserLifecycleTransaction, DEFAULT_USER_LIFECYCLE_TIMEOUTS, throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS, validateUserLifecycleTimeouts, type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { createFencedOutbox } from "../delivery/outbox";
import {
  sealFailureDiagnosticSchema, sealLocalFailureSchema,
  type SealFailureDiagnostic, type SealLocalFailure,
} from "./seal-delivery-disposition";

const id = z.uuid().transform((value) => value.toLowerCase());
const targetSchema = z.strictObject({ commandId: id, motionId: id });
const claimIdentity = targetSchema.extend({ type: z.literal("SEAL"), leaseToken: id, attemptCount: z.number().int().min(1).max(2_147_483_647) });
export interface SealDeliveryTarget { commandId: string; motionId: string }
export interface SealDeliveryClaim extends SealDeliveryTarget {
  type: "SEAL"; leaseToken: string; attemptCount: number; leaseExpiresAt: Date;
}
export interface SealReceiptCompletion {
  kind: "recorded" | "already-recorded" | "stale-owner" | "refused" | "conflict";
  applied: boolean;
}
export class InvalidSealDeliveryInputError extends Error {
  constructor() { super("Invalid SEAL delivery input"); this.name = "InvalidSealDeliveryInputError"; }
}
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new InvalidSealDeliveryInputError();
  return parsed.data;
}
function seconds(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 86_400) throw new InvalidSealDeliveryInputError();
}
function identity(input: Readonly<SealDeliveryClaim>) {
  // Capture primitives before any wait. leaseExpiresAt is metadata, not authority.
  return parse(z.object(claimIdentity.shape), input);
}

/** Inactive persistence only. No HTTP/signing, timers, heartbeat, recovery,
 * orchestration or result finalization. The caller must supply reviewed allowances;
 * no deployment timeout/lease profile is selected here.
 */
export function createSealDeliveryRepository(prisma: PrismaClient, options: {
  retryGapSeconds: number;
  lifecycleTimeouts?: UserLifecycleTimeouts;
  createId?: () => string;
}) {
  const retryGapSeconds = options.retryGapSeconds;
  seconds(retryGapSeconds);
  const timeouts = { ...(options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS) };
  validateUserLifecycleTimeouts(timeouts);
  const createId = options.createId ?? randomUUID, outbox = createFencedOutbox(prisma, "motion");

  async function transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await prisma.$transaction(async (tx) => {
        await configureUserLifecycleTransaction(tx, timeouts);
        return run(tx);
      }, USER_LIFECYCLE_TRANSACTION_OPTIONS);
    } catch (error) { throwUserLifecycleTimeout(error); }
  }
  async function lock(tx: Prisma.TransactionClient, target: SealDeliveryTarget, token: string | null, skipBusyMotion = false) {
    const motions = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM motions WHERE id=${target.motionId}::uuid FOR UPDATE ${skipBusyMotion ? Prisma.sql`SKIP LOCKED` : Prisma.empty}
    `;
    if (motions.length !== 1) return false;
    const commands = await tx.$queryRaw<Array<{ id: string; type: string; leaseToken: string | null }>>`
      SELECT id,type::text AS type,lease_token AS "leaseToken" FROM motion_commands
      WHERE motion_id=${target.motionId}::uuid ORDER BY id FOR UPDATE
    `;
    const command = commands.find((row) => row.id === target.commandId && row.type === "seal");
    if (!command) return false;
    // Lock only current/supplied active identities, not an unbounded array of
    // historical attempts. Immutable history is aggregated in the fresh read.
    await tx.$queryRaw`
      SELECT id FROM delivery_attempts WHERE motion_command_id=${target.commandId}::uuid
        AND (id=${command.leaseToken}::uuid OR id=${token}::uuid) ORDER BY id FOR UPDATE
    `;
    return true;
  }
  async function proof(tx: Prisma.TransactionClient, target: SealDeliveryTarget) {
    return (await tx.$queryRaw<Array<{
      status: string; receipt: string | null; leaseToken: string | null; attemptCount: number;
      domainReady: boolean | null; due: boolean; leaseAvailable: boolean; historyReady: boolean; spaced: boolean;
    }>>`
      WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS now)
      SELECT c.status::text AS status,c.provider_tx_hash AS receipt,c.lease_token AS "leaseToken",c.attempt_count AS "attemptCount",
        c.next_attempt_at<=observed.now AS due,
        (c.lease_expires_at IS NULL OR c.lease_expires_at<=observed.now) AS "leaseAvailable",
        (c.attempt_count=(SELECT count(*) FROM delivery_attempts a WHERE a.motion_command_id=c.id)
          AND NOT EXISTS(SELECT 1 FROM delivery_attempts a WHERE a.motion_command_id=c.id
            AND (a.legacy OR a.created_at>observed.now OR a.dispatch_started_at>observed.now))) AS "historyReady",
        NOT EXISTS(SELECT 1 FROM delivery_attempts a WHERE a.motion_command_id=c.id
          AND a.dispatch_started_at + ${retryGapSeconds} * interval '1 second'>observed.now) AS spaced,
        (m.status='SEAL_IN_PROGRESS' AND m.closes_at<=observed.now AND m.opens_at<=observed.now
          AND m.opens_at<m.closes_at AND m.cancel_reason IS NULL AND m.cancelled_at IS NULL AND m.cancelled_by_user_id IS NULL
          AND NOT EXISTS(SELECT 1 FROM motion_cancellation_requests WHERE motion_id=m.id)
          AND NOT EXISTS(SELECT 1 FROM motion_commands WHERE motion_id=m.id AND type='cancel')
          AND EXISTS(SELECT 1 FROM motion_commands o JOIN motion_roster_snapshots r ON r.motion_id=o.motion_id
            WHERE o.motion_id=m.id AND o.type='open' AND o.status='delivered'
              AND char_length(o.provider_tx_hash)=64 AND o.provider_tx_hash ~ '^[0-9a-f]{64}$'
              AND o.first_confirmation_timely IS TRUE AND o.first_confirmed_at>=r.frozen_at
              AND o.first_confirmed_at<=observed.now AND open_confirmation_is_timely(o.first_confirmed_at,m.closes_at))) AS "domainReady"
      FROM motion_commands c JOIN motions m ON m.id=c.motion_id CROSS JOIN observed
      WHERE c.id=${target.commandId}::uuid AND c.motion_id=${target.motionId}::uuid AND c.type='seal'
    `)[0];
  }
  async function attemptProof(tx: Prisma.TransactionClient, claim: ReturnType<typeof identity>) {
    return (await tx.$queryRaw<Array<{
      state: string; observed: boolean; outcome: string | null; errorCode: string | null; legacy: boolean;
    }>>`
      SELECT state::text AS state,observed_at IS NOT NULL AS observed,outcome,error_code AS "errorCode",legacy
      FROM delivery_attempts WHERE id=${claim.leaseToken}::uuid AND motion_command_id=${claim.commandId}::uuid
        AND erasure_event_id IS NULL
    `)[0];
  }

  return {
    async listPendingCandidates(limit: number, after?: string): Promise<SealDeliveryTarget[]> {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new InvalidSealDeliveryInputError();
      const cursor = after === undefined ? null : parse(id, after);
      // Discovery is not admission. Advance the UUID cursor past refused/busy
      // candidates and restart each later sweep; no command locks or batch leases.
      return prisma.$queryRaw<SealDeliveryTarget[]>`
        SELECT id AS "commandId",motion_id AS "motionId" FROM motion_commands
        WHERE type='seal' AND status='pending' AND next_attempt_at<=clock_timestamp()
          AND (lease_expires_at IS NULL OR lease_expires_at<=clock_timestamp())
          AND (${cursor}::uuid IS NULL OR id>${cursor}::uuid) ORDER BY id LIMIT ${limit}
      `;
    },
    async tryClaim(input: Readonly<SealDeliveryTarget>, leaseSeconds: number): Promise<SealDeliveryClaim | null> {
      const target = parse(targetSchema, input); seconds(leaseSeconds);
      return transaction(async (tx) => {
        if (!await lock(tx, target, null, true)) return null;
        const state = await proof(tx, target);
        if (!state || state.domainReady !== true || !state.due || !state.leaseAvailable || !state.historyReady || !state.spaced
          || state.status !== "pending" || state.receipt !== null || state.attemptCount >= 2_147_483_647) return null;
        const token = parse(id, createId());
        const [claimed] = await tx.$queryRaw<SealDeliveryClaim[]>`
          WITH grant_time AS MATERIALIZED (SELECT clock_timestamp() AS now), claimed AS (
            UPDATE motion_commands SET lease_token=${token}::uuid,
              lease_expires_at=grant_time.now+${leaseSeconds}*interval '1 second',attempt_count=attempt_count+1
            FROM grant_time WHERE id=${target.commandId}::uuid AND motion_id=${target.motionId}::uuid AND type='seal'
              AND status='pending' AND provider_tx_hash IS NULL AND next_attempt_at<=grant_time.now
              AND (lease_expires_at IS NULL OR lease_expires_at<=grant_time.now)
            RETURNING id,lease_token,lease_expires_at,attempt_count
          ), attempt AS (
            INSERT INTO delivery_attempts(id,motion_command_id,created_at,initial_lease_expires_at)
            SELECT c.lease_token,c.id,g.now,c.lease_expires_at FROM claimed c CROSS JOIN grant_time g RETURNING id
          ) SELECT c.id AS "commandId",${target.motionId}::uuid AS "motionId",'SEAL' AS type,
            c.lease_token AS "leaseToken",c.lease_expires_at AS "leaseExpiresAt",c.attempt_count AS "attemptCount"
          FROM claimed c JOIN attempt a ON a.id=c.lease_token
        `;
        if (!claimed) return null;
        if (state.leaseToken !== null) await tx.$executeRaw`
          UPDATE delivery_attempts SET state='unresolved' WHERE id=${state.leaseToken}::uuid
            AND motion_command_id=${target.commandId}::uuid AND state='dispatching' AND observed_at IS NULL AND NOT legacy
        `;
        return Object.freeze(claimed);
      });
    },
    async beginDispatch(input: Readonly<SealDeliveryClaim>, minimumRemainingSeconds: number): Promise<boolean> {
      const claim = identity(input); seconds(minimumRemainingSeconds);
      return transaction(async (tx) => {
        if (!await lock(tx, claim, claim.leaseToken)) return false;
        const state = await proof(tx, claim);
        if (!state || state.domainReady !== true || !state.historyReady || !state.spaced || !state.due
          || state.status !== "pending" || state.receipt !== null) return false;
        return await tx.$executeRaw`
          WITH permission AS MATERIALIZED (SELECT clock_timestamp() AS now)
          UPDATE delivery_attempts SET state='dispatching',dispatch_started_at=permission.now FROM permission
          WHERE id=${claim.leaseToken}::uuid AND motion_command_id=${claim.commandId}::uuid AND state='claimed' AND NOT legacy
            AND EXISTS(SELECT 1 FROM motion_commands c WHERE c.id=${claim.commandId}::uuid AND c.motion_id=${claim.motionId}::uuid
              AND c.type='seal' AND c.status='pending' AND c.lease_token=${claim.leaseToken}::uuid
              AND c.attempt_count=${claim.attemptCount} AND c.lease_expires_at>permission.now+${minimumRemainingSeconds}*interval '1 second')
        ` === 1;
      });
    },
    async recordAcknowledgement(input: Readonly<SealDeliveryClaim>, hash: string): Promise<SealReceiptCompletion> {
      const claim = identity(input), receipt = parse(z.string().length(64).regex(/^[0-9a-f]{64}$/u), hash);
      return transaction(async (tx) => {
        if (!await lock(tx, claim, claim.leaseToken)) return { kind: "refused", applied: false };
        const [attempt] = await tx.$queryRaw<Array<{ state: string; observed: boolean; outcome: string | null; legacy: boolean }>>`
          SELECT state::text AS state,observed_at IS NOT NULL AS observed,outcome,legacy FROM delivery_attempts
          WHERE id=${claim.leaseToken}::uuid AND motion_command_id=${claim.commandId}::uuid AND erasure_event_id IS NULL
        `;
        const state = await proof(tx, claim);
        if (!attempt || attempt.legacy || !state) return { kind: "refused", applied: false };
        // A generation mismatch is not evidence from an old sender. In particular,
        // never consume the active attempt's observation on a forged generation.
        if (claim.attemptCount > state.attemptCount
          || (state.leaseToken === claim.leaseToken && state.attemptCount !== claim.attemptCount)) {
          return { kind: "refused", applied: false };
        }
        if (attempt.observed) {
          if (attempt.outcome === "delivered" && state.status === "delivered" && state.attemptCount === claim.attemptCount) {
            return { kind: state.receipt === receipt ? "already-recorded" : "conflict", applied: false };
          }
          return { kind: "refused", applied: false };
        }
        if (!["dispatching", "unresolved"].includes(attempt.state)) return { kind: "refused", applied: false };
        const owned = state.status === "pending" && state.leaseToken === claim.leaseToken
          && state.attemptCount === claim.attemptCount && !state.leaseAvailable;
        if (!owned || state.domainReady !== true || !state.historyReady) {
          // Preserve only this already-dispatched attempt's permitted observation.
          // No stale canonical hash store, job write or phase fabrication.
          await tx.$executeRaw`
            UPDATE delivery_attempts SET state='responded',observed_at=clock_timestamp(),outcome='delivered'
            WHERE id=${claim.leaseToken}::uuid AND motion_command_id=${claim.commandId}::uuid
              AND state IN ('dispatching','unresolved') AND observed_at IS NULL AND NOT legacy
          `;
          return { kind: owned ? "refused" : "stale-owner", applied: false };
        }
        const conflict = state.receipt !== null && state.receipt !== receipt;
        const applied = await outbox.finishInTransaction(tx, claim.commandId, claim.leaseToken,
          conflict ? { kind: "blocked", errorCode: "seal_receipt_conflict" } : { kind: "delivered" }, 1,
          conflict ? undefined : async () => {
            const changed = await tx.$executeRaw`
              UPDATE motion_commands SET provider_tx_hash=${receipt} WHERE id=${claim.commandId}::uuid
                AND motion_id=${claim.motionId}::uuid AND type='seal' AND status='delivered' AND attempt_count=${claim.attemptCount}
            `;
            if (changed !== 1) throw new Error("SEAL receipt persistence refused");
          });
        return { kind: applied ? conflict ? "conflict" : "recorded" : "stale-owner", applied };
      });
    },
    async recordFailure(input: Readonly<SealDeliveryClaim>, inputDiagnostic: Readonly<SealFailureDiagnostic>): Promise<SealReceiptCompletion> {
      const claim = identity(input), diagnostic = parse(sealFailureDiagnosticSchema, inputDiagnostic);
      const retry = diagnostic.kind === "documented-retry" || diagnostic.kind === "transport-unknown";
      const outcome = retry ? "retry" : "blocked";
      return transaction(async (tx) => {
        if (!await lock(tx, claim, claim.leaseToken)) return { kind: "refused", applied: false };
        const state = await proof(tx, claim), attempt = await attemptProof(tx, claim);
        if (!state || !attempt || attempt.legacy || claim.attemptCount > state.attemptCount
          || (state.leaseToken === claim.leaseToken && state.attemptCount !== claim.attemptCount)) {
          return { kind: "refused", applied: false };
        }
        if (attempt.observed) {
          // Replay concerns only this attempt's immutable observation, never
          // current command authority. A different callback cannot replace it.
          return { kind: attempt.outcome === outcome && attempt.errorCode === diagnostic.errorCode
            ? "already-recorded" : "conflict", applied: false };
        }
        if (!["dispatching", "unresolved"].includes(attempt.state)) return { kind: "refused", applied: false };
        const owned = state.status === "pending" && state.leaseToken === claim.leaseToken
          && state.attemptCount === claim.attemptCount && !state.leaseAvailable;
        const admissible = owned && state.domainReady === true && state.historyReady && state.receipt === null;
        // Even a stale dispatched sender may retain its own permitted observation;
        // only the separately fenced command update below can apply disposition.
        const observed = await tx.$executeRaw`
          UPDATE delivery_attempts SET state=${retry ? "unresolved" : "responded"}::delivery_attempt_state,
            observed_at=clock_timestamp(),outcome=${outcome},error_code=${diagnostic.errorCode}
          WHERE id=${claim.leaseToken}::uuid AND motion_command_id=${claim.commandId}::uuid
            AND state IN ('dispatching','unresolved') AND observed_at IS NULL AND NOT legacy
        `;
        if (observed !== 1) return { kind: "refused", applied: false };
        if (!admissible) return { kind: owned ? "refused" : "stale-owner", applied: false };
        // Observe first, sample acceptance afterwards: an observation-trigger wait
        // may exhaust the lease. Preserve a later existing deadline, including its
        // native submillisecond precision; do not replace it with a JS Date.
        const applied = await tx.$executeRaw`
          WITH acceptance AS MATERIALIZED (SELECT clock_timestamp() AS now)
          UPDATE motion_commands SET status=${retry ? "pending" : "blocked"}::motion_command_status,
            last_error_code=${diagnostic.errorCode},lease_token=NULL,lease_expires_at=NULL,
            completed_at=${retry ? Prisma.sql`NULL` : Prisma.sql`acceptance.now`},
            next_attempt_at=${retry ? Prisma.sql`GREATEST(next_attempt_at,acceptance.now+${retryGapSeconds}*interval '1 second')` : Prisma.sql`next_attempt_at`}
          FROM acceptance WHERE id=${claim.commandId}::uuid AND motion_id=${claim.motionId}::uuid
            AND type='seal' AND status='pending' AND provider_tx_hash IS NULL
            AND lease_token=${claim.leaseToken}::uuid AND attempt_count=${claim.attemptCount}
            AND lease_expires_at>acceptance.now
        ` === 1;
        return { kind: applied ? "recorded" : "stale-owner", applied };
      });
    },
    async finishLocalFailure(input: Readonly<SealDeliveryClaim>, inputFailure: Readonly<SealLocalFailure>): Promise<SealReceiptCompletion> {
      const claim = identity(input), failure = parse(sealLocalFailureSchema, inputFailure);
      return transaction(async (tx) => {
        if (!await lock(tx, claim, claim.leaseToken)) return { kind: "refused", applied: false };
        const state = await proof(tx, claim), attempt = await attemptProof(tx, claim);
        if (!state || !attempt || attempt.legacy || claim.attemptCount > state.attemptCount
          || (state.leaseToken === claim.leaseToken && state.attemptCount !== claim.attemptCount)
          || attempt.observed || attempt.state !== failure.phase) return { kind: "refused", applied: false };
        const owned = state.status === "pending" && state.leaseToken === claim.leaseToken
          && state.attemptCount === claim.attemptCount && !state.leaseAvailable;
        if (!owned) return { kind: "stale-owner", applied: false };
        if (state.domainReady !== true || !state.historyReady || state.receipt !== null) return { kind: "refused", applied: false };
        // No attempt UPDATE: neither claimed nor dispatching means a remote
        // failure occurred. Keep actual phase/permission, without fake observation.
        const applied = await tx.$executeRaw`
          WITH disposition AS MATERIALIZED (SELECT clock_timestamp() AS now)
          UPDATE motion_commands SET last_error_code=${failure.errorCode},lease_token=NULL,lease_expires_at=NULL,
            next_attempt_at=GREATEST(next_attempt_at,disposition.now+${retryGapSeconds}*interval '1 second')
          FROM disposition WHERE id=${claim.commandId}::uuid AND motion_id=${claim.motionId}::uuid
            AND type='seal' AND status='pending' AND provider_tx_hash IS NULL
            AND lease_token=${claim.leaseToken}::uuid AND attempt_count=${claim.attemptCount}
            AND lease_expires_at>disposition.now
        ` === 1;
        return { kind: applied ? "recorded" : "stale-owner", applied };
      });
    },
  };
}
