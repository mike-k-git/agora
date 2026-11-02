import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { createFencedOutbox } from "./outbox";
import {
  RecoveryRefusedError, sanitizeRecoveryErrorCode,
  type RecoveryInspection, type RecoveryRepository,
  type RecoveryListItem,
  type RecoveryRequest, type RecoveryResult, type RecoveryTarget,
} from "./recovery";

interface Job extends RecoveryInspection { type: string | null }

// All identifiers come from this closed set; no operator-supplied SQL names.
function identifiers(kind: RecoveryTarget["kind"]) {
  return {
    table: Prisma.raw(kind === "open" ? "motion_commands" : "account_erasure_deliveries"),
    key: Prisma.raw(kind === "open" ? "id" : "event_id"),
    attemptKey: Prisma.raw(kind === "open" ? "motion_command_id" : "erasure_event_id"),
  };
}

export function createRecoveryRepository(prisma: PrismaClient): RecoveryRepository {
  const transactions = createFencedOutbox(prisma, "motion");

  async function load(tx: Prisma.TransactionClient, target: RecoveryTarget): Promise<Job> {
    const { table, key, attemptKey } = identifiers(target.kind);
    const rows = await tx.$queryRaw<Job[]>`
      SELECT j.${key} AS "jobId", j.status::text AS status,
        j.attempt_count AS "attemptCount", j.last_error_code AS "lastErrorCode",
        j.lease_token IS NOT NULL AS "leasePresent",
        (j.lease_token IS NOT NULL AND j.lease_expires_at > clock_timestamp()) AS "leaseActive",
        j.lease_expires_at AS "leaseExpiresAt", j.next_attempt_at AS "nextAttemptAt",
        ${target.kind === "open" ? Prisma.sql`j.type::text` : Prisma.sql`NULL::text`} AS type,
        ${target.kind === "open" ? Prisma.sql`j.provider_tx_hash IS NOT NULL` : Prisma.sql`false`} AS "providerReceiptRecorded",
        (SELECT count(*)::integer FROM delivery_attempts a WHERE a.${attemptKey} = j.${key} AND a.state = 'dispatching') AS "dispatchingAttemptCount",
        (SELECT count(*)::integer FROM delivery_attempts a WHERE a.${attemptKey} = j.${key} AND a.state = 'unresolved') AS "unresolvedAttemptCount",
        (SELECT count(*)::integer FROM delivery_attempts a WHERE a.${attemptKey} = j.${key} AND a.legacy) AS "legacyAttemptCount"
      FROM ${table} j WHERE j.${key} = ${target.jobId}::uuid
    `;
    const row = rows[0];
    if (!row) throw new RecoveryRefusedError("not_found");
    if (target.kind === "open" && row.type !== "open") throw new RecoveryRefusedError("unsupported_job");
    return { ...row, kind: target.kind };
  }

  return {
    list: (query) => transactions.withTransaction(async (tx) => {
      const sources: Prisma.Sql[] = [];
      if (query.kind !== "open") {
        sources.push(Prisma.sql`
          SELECT 'erasure'::text AS kind, event_id AS "jobId", status::text AS status,
            attempt_count AS "attemptCount", last_error_code AS "lastErrorCode"
          FROM account_erasure_deliveries
          WHERE status = ${query.status}::account_erasure_delivery_status
        `);
      }
      if (query.kind !== "erasure" && query.status === "blocked") {
        sources.push(Prisma.sql`
          SELECT 'open'::text AS kind, id AS "jobId", status::text AS status,
            attempt_count AS "attemptCount", last_error_code AS "lastErrorCode"
          FROM motion_commands WHERE type = 'open' AND status = 'blocked'
        `);
      }
      // One bounded read snapshot, no job/domain row locks or payload joins.
      // C collation and UUID ordering also define the keyset cursor comparison.
      const rows = await tx.$queryRaw<RecoveryListItem[]>`
        WITH jobs AS (${Prisma.join(sources, " UNION ALL ")})
        SELECT kind, "jobId", status, "attemptCount", "lastErrorCode" FROM jobs
        ${query.after === undefined ? Prisma.empty : Prisma.sql`
          WHERE (kind COLLATE "C", "jobId") > (${query.after.kind}::text COLLATE "C", ${query.after.jobId}::uuid)
        `}
        ORDER BY kind COLLATE "C", "jobId" LIMIT ${query.limit + 1}
      `;
      const items = rows.slice(0, query.limit).map((row) => ({
        kind: row.kind, jobId: row.jobId, status: row.status,
        attemptCount: row.attemptCount, lastErrorCode: sanitizeRecoveryErrorCode(row.lastErrorCode),
      }));
      const last = items.at(-1);
      return { items, nextCursor: rows.length > query.limit && last !== undefined
        ? { kind: last.kind, jobId: last.jobId } : null };
    }),
    inspect: (target) => transactions.withTransaction(async (tx) => {
      const { type: _type, ...row } = await load(tx, target);
      return { ...row, lastErrorCode: sanitizeRecoveryErrorCode(row.lastErrorCode) };
    }),
    recover: (request, actor) => transactions.withTransaction(async (tx) => {
      // Request-before-job order serializes duplicate request IDs even when they
      // name different jobs. Workers never acquire this request lock.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`core.delivery-recovery:${request.requestId}`}::text, 0::bigint))`;
      if (await tx.motionCancellationRequest.findUnique({ where: { id: request.requestId } })) throw new RecoveryRefusedError("request_conflict");
      const previous = await tx.deliveryRecoveryRequest.findUnique({ where: { id: request.requestId } });
      if (previous) {
        if (previous.motionCommandId !== (request.kind === "open" ? request.jobId : null)
          || previous.erasureEventId !== (request.kind === "erasure" ? request.jobId : null)
          || previous.action !== request.action || previous.reasonCode !== request.reasonCode
          || previous.actorUid !== actor.uid || previous.actorGid !== actor.gid
          || previous.previousStatus !== request.expectedStatus || previous.previousAttemptCount !== request.expectedAttemptCount) {
          throw new RecoveryRefusedError("request_conflict");
        }
        return result(request, previous.createdAt, true);
      }

      const { table, key } = identifiers(request.kind);
      // No domain row is acquired after this lock; recovery never changes a
      // motion. Expiry/state are sampled only after obtaining the job lock.
      await tx.$queryRaw`SELECT ${key} FROM ${table} WHERE ${key} = ${request.jobId}::uuid FOR UPDATE`;
      const job = await load(tx, request);
      if (job.status !== request.expectedStatus || job.attemptCount !== request.expectedAttemptCount) {
        throw new RecoveryRefusedError("state_changed");
      }
      if (job.leasePresent || job.leaseExpiresAt !== null) throw new RecoveryRefusedError("lease_present");
      const changed = await tx.$executeRaw`
        UPDATE ${table} SET status = 'pending', next_attempt_at = clock_timestamp(), last_error_code = NULL,
          lease_token = NULL, lease_expires_at = NULL
          ${request.kind === "open" ? Prisma.sql`, completed_at = NULL` : Prisma.empty}
        WHERE ${key} = ${request.jobId}::uuid AND status::text = ${request.expectedStatus}
          AND attempt_count = ${request.expectedAttemptCount} AND lease_token IS NULL AND lease_expires_at IS NULL
      `;
      if (changed !== 1) throw new RecoveryRefusedError("state_changed");
      const audit = await tx.deliveryRecoveryRequest.create({ data: {
        id: request.requestId,
        motionCommandId: request.kind === "open" ? request.jobId : null,
        erasureEventId: request.kind === "erasure" ? request.jobId : null,
        action: request.action, reasonCode: request.reasonCode, actorUid: actor.uid, actorGid: actor.gid,
        previousStatus: request.expectedStatus, previousAttemptCount: request.expectedAttemptCount,
      } });
      return result(request, audit.createdAt, false);
    }),
  };
}

function result(request: RecoveryRequest, requeuedAt: Date, alreadyApplied: boolean): RecoveryResult {
  return { kind: request.kind, jobId: request.jobId, requestId: request.requestId, action: request.action, requeuedAt, alreadyApplied };
}
