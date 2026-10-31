import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { PrismaClient } from "../../generated/prisma/client";
import {
  configureUserLifecycleTransaction,
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
  validateUserLifecycleTimeouts,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { withMotionStatusActor } from "./status-actor";

const idSchema = z.uuid().transform((id) => id.toLowerCase());
export type ScheduledCloseResult =
  | { kind: "created" | "existing"; commandId: string }
  | { kind: "not-ready" }
  | { kind: "operator-required"; errorCode: "invalid_close_state" | "invalid_open_evidence" | "close_intent_conflict" };

/** Inactive repository only. Discovery is not admission; no HTTP, signing,
 * scheduling, notification, result or receipt storage is performed here.
 */
export function createScheduledCloseRepository(prisma: PrismaClient, options: {
  createId?: () => string;
  lifecycleTimeouts?: UserLifecycleTimeouts;
} = {}) {
  const createId = options.createId ?? randomUUID;
  const timeouts = { ...(options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS) };
  validateUserLifecycleTimeouts(timeouts);
  return {
    async listDueCloseCandidates(limit: number, after?: string): Promise<string[]> {
      const cursor = after === undefined ? undefined : idSchema.safeParse(after);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || cursor?.success === false) {
        throw new Error("Invalid scheduled close discovery bounds");
      }
      // Bounded keyset scan, including inconsistent due OPEN rows for explicit
      // handling. Caller must advance past refusals and restart each later pass.
      const rows = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM motions
        WHERE status = 'OPEN'::motion_status AND closes_at <= clock_timestamp()
          AND (${cursor?.data ?? null}::uuid IS NULL OR id > ${cursor?.data ?? null}::uuid)
        ORDER BY id LIMIT ${limit}
      `;
      return rows.map(({ id }) => id);
    },
    async prepareScheduledClose(input: string): Promise<ScheduledCloseResult> {
      const parsed = idSchema.safeParse(input);
      if (!parsed.success) throw new Error("Invalid scheduled close target");
      const motionId = parsed.data;
      try {
        return await prisma.$transaction(async (tx): Promise<ScheduledCloseResult> => {
          await configureUserLifecycleTransaction(tx, timeouts);
          const motions = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM motions WHERE id = ${motionId}::uuid FOR UPDATE
          `;
          if (motions.length !== 1) return { kind: "not-ready" };
          // Motion before commands, matching completion/cancellation and ballot
          // preflight. Absent commands are protected by the motion-writer protocol,
          // not by an FK lock or enum ordering. Never wait on a motion while holding
          // a command. No user locks are required to close frozen governance data.
          const commands = await tx.$queryRaw<Array<{ id: string; type: string }>>`
            SELECT id, type::text AS type FROM motion_commands
            WHERE motion_id = ${motionId}::uuid ORDER BY id FOR UPDATE
          `;
          // One native post-wait clock sample; no JS Date truncation, discovery
          // timestamp or transaction-start time may decide deadline/evidence.
          const [proof] = await tx.$queryRaw<Array<{
            status: string | null; due: boolean | null; stopping: boolean; confirmed: boolean;
          }>>`
            WITH observed AS MATERIALIZED (SELECT clock_timestamp() AS now)
            SELECT m.status::text AS status, m.closes_at <= observed.now AS due,
              (m.cancel_reason IS NOT NULL OR m.cancelled_at IS NOT NULL OR m.cancelled_by_user_id IS NOT NULL
                OR EXISTS (SELECT 1 FROM motion_cancellation_requests WHERE motion_id = m.id)
                OR EXISTS (SELECT 1 FROM motion_commands WHERE motion_id = m.id AND type = 'cancel')) AS stopping,
              EXISTS (
                SELECT 1 FROM motion_commands c JOIN motion_roster_snapshots r ON r.motion_id = c.motion_id
                WHERE c.motion_id = m.id AND c.type = 'open' AND c.status = 'delivered'
                  AND char_length(c.provider_tx_hash) = 64 AND c.provider_tx_hash ~ '^[0-9a-f]{64}$'
                  AND c.first_confirmation_timely IS TRUE
                  AND c.first_confirmed_at >= r.frozen_at AND c.first_confirmed_at <= observed.now
                  AND open_confirmation_is_timely(c.first_confirmed_at, m.closes_at)
                  AND m.opens_at IS NOT NULL AND m.opens_at < m.closes_at AND m.opens_at <= observed.now
              ) AS confirmed
            FROM motions m CROSS JOIN observed WHERE m.id = ${motionId}::uuid
          `;
          if (!proof) return { kind: "operator-required", errorCode: "invalid_close_state" };
          const seal = commands.find((command) => command.type === "seal");
          if (proof.status !== "OPEN" && proof.status !== "SEAL_IN_PROGRESS" && proof.status !== "SEAL_FAILED") {
            return { kind: "not-ready" };
          }
          if (proof.stopping) return seal
            ? { kind: "operator-required", errorCode: "close_intent_conflict" }
            : { kind: "not-ready" };
          if (proof.due === null) return { kind: "operator-required", errorCode: "invalid_close_state" };
          if (!proof.due) return { kind: "not-ready" };
          if (!proof.confirmed) return { kind: "operator-required", errorCode: "invalid_open_evidence" };
          if (seal) return proof.status === "OPEN"
            ? { kind: "operator-required", errorCode: "close_intent_conflict" }
            : { kind: "existing", commandId: seal.id };
          if (proof.status !== "OPEN") return { kind: "operator-required", errorCode: "invalid_close_state" };

          const commandId = idSchema.parse(createId());
          await tx.$executeRaw`
            INSERT INTO motion_commands (id, motion_id, type, created_at, next_attempt_at)
            VALUES (${commandId}::uuid, ${motionId}::uuid, 'seal', clock_timestamp(), clock_timestamp())
          `;
          await withMotionStatusActor(tx, null, () => tx.$executeRaw`
            UPDATE motions SET status = 'SEAL_IN_PROGRESS', updated_at = clock_timestamp()
            WHERE id = ${motionId}::uuid
          `);
          return { kind: "created", commandId };
        }, USER_LIFECYCLE_TRANSACTION_OPTIONS);
      } catch (error: unknown) { throwUserLifecycleTimeout(error); }
    },
  };
}
