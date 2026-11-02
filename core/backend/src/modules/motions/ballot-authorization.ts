import { z } from "zod";

import type { PrismaClient } from "../../generated/prisma/client";
import {
  configureUserLifecycleTransaction,
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  isActiveLifecycleUser,
  lockUserLifecycleShared,
  throwUserLifecycleTimeout,
  USER_LIFECYCLE_TRANSACTION_OPTIONS,
  validateUserLifecycleTimeouts,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { BallotActionRefusedError, type BallotActorTarget } from "./ballot-action";

const targetSchema = z.strictObject({ userId: z.uuid(), motionId: z.uuid(), unitId: z.uuid() });

/** Inactive preflight only. The future route must supply the authenticated user.
 * Never keeps a transaction/lock open across signing or VMS I/O. Frozen rights,
 * not administrator standing or a fresh membership query, authorize this unit.
 */
export function createBallotAuthorizationRepository(
  prisma: PrismaClient,
  options: { lifecycleTimeouts?: UserLifecycleTimeouts } = {},
) {
  const timeouts = options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS;
  validateUserLifecycleTimeouts(timeouts);

  return {
    async authorize(input: Readonly<BallotActorTarget>): Promise<{ closesAt: Date }> {
      const parsed = targetSchema.safeParse(input);
      if (!parsed.success) throw new BallotActionRefusedError("access_refused");
      // Snapshot primitive identity before the first await, including direct callers.
      const { userId, motionId, unitId } = parsed.data;
      try {
        return await prisma.$transaction(async (tx) => {
          await configureUserLifecycleTransaction(tx, timeouts);
          // Existing-motion order: motion -> lifecycle -> command. In particular,
          // never hold a user lock while waiting behind publication/freeze's motion.
          // All supported stop/closing writers must lock the motion before intent.
          const motions = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM motions WHERE id = ${motionId}::uuid FOR SHARE
          `;
          if (motions.length !== 1 || !isActiveLifecycleUser(await lockUserLifecycleShared(tx, userId))) {
            throw new BallotActionRefusedError("access_refused");
          }
          const [rights] = await tx.$queryRaw<Array<{ authorized: boolean }>>`
            SELECT EXISTS (
              SELECT 1 FROM motion_roster_units ru
              JOIN motion_roster_authorizations a ON a.roster_unit_id = ru.id
              WHERE ru.motion_id = ${motionId}::uuid AND ru.unit_id = ${unitId}::uuid
                AND a.user_id = ${userId}::uuid
            ) AS authorized
          `;
          if (rights?.authorized !== true) throw new BallotActionRefusedError("access_refused");

          // A terminal requeue can change command state without changing motion
          // status. Serialize that row too; only a delivered, verified OPEN is usable.
          await tx.$queryRaw`
            SELECT id FROM motion_commands
            WHERE motion_id = ${motionId}::uuid AND type = 'open'::motion_command_type
            FOR SHARE
          `;
          // Fresh READ COMMITTED statement after ALL waits. SQL preserves native
          // timestamp precision; do not classify timeliness with JS Date rounding.
          const [proof] = await tx.$queryRaw<Array<{
            closesAt: Date | null; ready: boolean | null; deadlineReached: boolean | null;
          }>>`
            SELECT m.closes_at AS "closesAt",
              m.status = 'OPEN'::motion_status
              AND m.opens_at <= clock_timestamp()
              AND m.cancel_reason IS NULL AND m.cancelled_at IS NULL AND m.cancelled_by_user_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM motion_cancellation_requests WHERE motion_id = m.id)
              AND NOT EXISTS (SELECT 1 FROM motion_commands
                WHERE motion_id = m.id AND type IN ('seal'::motion_command_type, 'cancel'::motion_command_type))
              AND EXISTS (
                SELECT 1 FROM motion_commands c JOIN motion_roster_snapshots r ON r.motion_id = c.motion_id
                WHERE c.motion_id = m.id AND c.type = 'open'::motion_command_type
                  AND c.status = 'delivered'::motion_command_status
                  AND c.provider_tx_hash ~ '^[0-9a-f]{64}$'
                  AND c.first_confirmation_timely IS TRUE
                  AND c.first_confirmed_at >= r.frozen_at
                  AND c.first_confirmed_at <= clock_timestamp()
                  AND open_confirmation_is_timely(c.first_confirmed_at, m.closes_at)
              ) AS ready,
              clock_timestamp() >= date_trunc('second', m.closes_at) AS "deadlineReached"
            FROM motions m WHERE m.id = ${motionId}::uuid
          `;
          if (proof?.ready !== true || proof.closesAt === null) throw new BallotActionRefusedError("motion_unavailable");
          // Same conservative whole-second cutoff as the existing user signer.
          if (proof.deadlineReached !== false) throw new BallotActionRefusedError("deadline_reached");
          return { closesAt: proof.closesAt };
        }, USER_LIFECYCLE_TRANSACTION_OPTIONS);
      } catch (error: unknown) {
        throwUserLifecycleTimeout(error);
      }
    },
  };
}
