import { randomUUID } from "node:crypto";

import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  configureUserLifecycleTransaction,
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
} from "../auth/user-lifecycle";

export interface DeliveryLease {
  leaseToken: string;
  leaseExpiresAt: Date;
  attemptCount: number;
}

export interface OutboxClaim extends DeliveryLease {
  jobId: string;
}

export type OutboxOutcome =
  | { kind: "delivered" | "duplicate" }
  | { kind: "blocked" | "retry"; errorCode: string };

function seconds(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 86_400) {
    throw new Error("Delivery duration must be an integer between 1 and 86400 seconds");
  }
}

// SQL identifiers are selected exclusively from these two Core-owned tables;
// callers cannot supply table/column names. Raw SQL provides SKIP LOCKED,
// database-clock deadlines, and fences that Prisma cannot express together.
export function createFencedOutbox(prisma: PrismaClient, kind: "motion" | "erasure") {
  const motion = kind === "motion";
  const table = Prisma.raw(motion ? "motion_commands" : "account_erasure_deliveries");
  const key = Prisma.raw(motion ? "id" : "event_id");
  const attemptKey = Prisma.raw(motion ? "motion_command_id" : "erasure_event_id");
  const statusType = Prisma.raw(motion ? "motion_command_status" : "account_erasure_delivery_status");

  async function transaction<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await prisma.$transaction(async (tx) => {
        await configureUserLifecycleTransaction(tx, DEFAULT_USER_LIFECYCLE_TIMEOUTS);
        return callback(tx);
      }, USER_LIFECYCLE_TRANSACTION_OPTIONS);
    } catch (error) {
      throwUserLifecycleTimeout(error);
    }
  }

  async function lockJob(tx: Prisma.TransactionClient, jobId: string): Promise<void> {
    // Lock first, then evaluate expiry in a separate statement. A waiter must
    // not apply a deadline sampled before the row lock became available.
    await tx.$queryRaw`
      SELECT ${key} FROM ${table} WHERE ${key} = ${jobId}::uuid FOR UPDATE
    `;
  }

  // Callers composing a domain transition must lock the domain row first, then
  // use this operation in the same bounded transaction. A lost lease may record
  // its own observation, but onApplied runs only for the current fenced owner.
  async function finishInTransaction(
    tx: Prisma.TransactionClient,
    jobId: string,
    token: string,
    outcome: OutboxOutcome,
    retrySeconds = 1,
    onApplied?: (acceptedAt: string) => Promise<void>,
  ): Promise<boolean> {
    if (outcome.kind === "duplicate" && motion) throw new Error("Motion delivery cannot be duplicate");
    if (outcome.kind === "retry") seconds(retrySeconds);
    const errorCode = "errorCode" in outcome ? outcome.errorCode : null;
    if (errorCode !== null && !/^[a-z][a-z0-9_]{0,254}$/u.test(errorCode)) {
      throw new Error("Delivery error code must be a sanitized identifier");
    }
    await lockJob(tx, jobId);
    // This is a client-reported observation, not a guarantee of remote
    // quiescence. Preserve it even when the subsequent job fence rejects it.
    const observed = await tx.$executeRaw`
      UPDATE delivery_attempts
      SET state = ${outcome.kind === "retry" ? "unresolved" : "responded"}::delivery_attempt_state,
          observed_at = clock_timestamp(), outcome = ${outcome.kind}, error_code = ${errorCode}
      WHERE id = ${token}::uuid AND ${attemptKey} = ${jobId}::uuid
        AND state IN ('dispatching', 'unresolved') AND observed_at IS NULL AND NOT legacy
    `;
    if (observed !== 1) return false;
    const status = outcome.kind === "delivered" ? "delivered"
      : outcome.kind === "duplicate" ? "duplicate"
      : outcome.kind === "blocked" ? "blocked" : "pending";
    const completion = motion
      ? Prisma.sql`, completed_at = ${outcome.kind === "retry" ? Prisma.sql`NULL` : Prisma.sql`clock_timestamp()`}`
      : Prisma.empty;
    const changed = await tx.$queryRaw<Array<{ acceptedAt: string }>>`
      WITH acceptance AS MATERIALIZED (SELECT clock_timestamp() AS now)
      UPDATE ${table}
      SET status = ${status}::${statusType}, last_error_code = ${errorCode},
          lease_token = NULL, lease_expires_at = NULL
          ${outcome.kind === "retry" ? Prisma.sql`, next_attempt_at = clock_timestamp() + ${retrySeconds} * interval '1 second'` : Prisma.empty}
          ${completion}
      FROM acceptance
      WHERE ${key} = ${jobId}::uuid AND status = 'pending'
        AND lease_token = ${token}::uuid AND lease_expires_at > acceptance.now
      RETURNING acceptance.now::text AS "acceptedAt"
    `;
    if (changed.length !== 1) return false;
    await onApplied?.(changed[0]!.acceptedAt);
    return true;
  }

  return {
    withTransaction: transaction,
    finishInTransaction,
    async claimPending(limit: number, leaseSeconds: number): Promise<OutboxClaim[]> {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("Delivery claim limit must be between 1 and 100");
      }
      seconds(leaseSeconds);
      return transaction(async (tx) => {
        const jobs = await tx.$queryRaw<Array<{ jobId: string; leaseToken: string | null }>>`
          SELECT ${key} AS "jobId", lease_token AS "leaseToken"
          FROM ${table}
          WHERE status = 'pending'
            AND next_attempt_at <= clock_timestamp()
            AND (lease_expires_at IS NULL OR lease_expires_at <= clock_timestamp())
            ${motion ? Prisma.sql`AND type = 'open'` : Prisma.empty}
            ${motion ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM motion_cancellation_requests r WHERE r.motion_id = motion_commands.motion_id)` : Prisma.empty}
          ORDER BY next_attempt_at, ${key}
          FOR UPDATE SKIP LOCKED
          LIMIT ${limit}
        `;
        const claims: OutboxClaim[] = [];
        for (const job of jobs) {
          if (job.leaseToken !== null) {
            await tx.$executeRaw`
              UPDATE delivery_attempts SET state = 'unresolved'
              WHERE id = ${job.leaseToken}::uuid AND ${attemptKey} = ${job.jobId}::uuid
                AND state = 'dispatching' AND observed_at IS NULL AND NOT legacy
            `;
          }
          const token = randomUUID();
          const rows = await tx.$queryRaw<Array<OutboxClaim & { createdAt: Date }>>`
            WITH grant_time AS MATERIALIZED (SELECT clock_timestamp() AS now)
            UPDATE ${table}
            SET lease_token = ${token}::uuid,
                lease_expires_at = grant_time.now + ${leaseSeconds} * interval '1 second',
                attempt_count = attempt_count + 1
            FROM grant_time
            WHERE ${key} = ${job.jobId}::uuid
            RETURNING ${key} AS "jobId", lease_token AS "leaseToken",
                      lease_expires_at AS "leaseExpiresAt", attempt_count AS "attemptCount",
                      grant_time.now AS "createdAt"
          `;
          const row = rows[0]!;
          await tx.deliveryAttempt.create({
            data: {
              id: token,
              motionCommandId: motion ? job.jobId : null,
              erasureEventId: motion ? null : job.jobId,
              createdAt: row.createdAt,
              initialLeaseExpiresAt: row.leaseExpiresAt,
            },
          });
          const { createdAt: _createdAt, ...claim } = row;
          claims.push(claim);
        }
        return claims;
      });
    },

    async beginDispatch(jobId: string, token: string, minimumRemainingSeconds = 0): Promise<boolean> {
      if (minimumRemainingSeconds !== 0) seconds(minimumRemainingSeconds);
      return transaction(async (tx) => {
        await lockJob(tx, jobId);
        const changed = await tx.$executeRaw`
          UPDATE delivery_attempts
          SET state = 'dispatching', dispatch_started_at = clock_timestamp()
          WHERE id = ${token}::uuid AND ${attemptKey} = ${jobId}::uuid
            AND state = 'claimed' AND NOT legacy
            AND EXISTS (
              SELECT 1 FROM ${table} WHERE ${key} = ${jobId}::uuid
                AND status = 'pending' AND lease_token = ${token}::uuid
                AND lease_expires_at > clock_timestamp() + ${minimumRemainingSeconds} * interval '1 second'
                ${motion ? Prisma.sql`AND NOT EXISTS (SELECT 1 FROM motion_cancellation_requests r WHERE r.motion_id = motion_commands.motion_id)` : Prisma.empty}
            )
        `;
        return changed === 1;
      });
    },

    async heartbeat(jobId: string, token: string, leaseSeconds: number): Promise<boolean> {
      seconds(leaseSeconds);
      return transaction(async (tx) => {
        await lockJob(tx, jobId);
        const changed = await tx.$executeRaw`
          UPDATE ${table}
          SET lease_expires_at = clock_timestamp() + ${leaseSeconds} * interval '1 second'
          WHERE ${key} = ${jobId}::uuid AND status = 'pending'
            AND lease_token = ${token}::uuid AND lease_expires_at > clock_timestamp()
            AND EXISTS (
              SELECT 1 FROM delivery_attempts WHERE id = ${token}::uuid
                AND ${attemptKey} = ${jobId}::uuid AND NOT legacy
                AND state IN ('claimed', 'dispatching') AND observed_at IS NULL
            )
        `;
        return changed === 1;
      });
    },

    async finish(jobId: string, token: string, outcome: OutboxOutcome, retrySeconds = 1): Promise<boolean> {
      return transaction((tx) => finishInTransaction(tx, jobId, token, outcome, retrySeconds));
    },

    async requeueTerminal(jobId: string): Promise<boolean> {
      return transaction(async (tx) => {
        await lockJob(tx, jobId);
        const changed = await tx.$executeRaw`
          UPDATE ${table}
          SET status = 'pending', next_attempt_at = clock_timestamp(), last_error_code = NULL,
              lease_token = NULL, lease_expires_at = NULL
              ${motion ? Prisma.sql`, completed_at = NULL` : Prisma.empty}
          WHERE ${key} = ${jobId}::uuid AND status <> 'pending'
        `;
        return changed === 1;
      });
    },
  };
}
