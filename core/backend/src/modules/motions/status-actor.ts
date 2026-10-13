import { z } from "zod";

import type { Prisma } from "../../generated/prisma/client";

const actorSetting = "agora.motion_status_actor";
const actorIdSchema = z.string().uuid();

/**
 * Supplies attribution to the #170 journal candidate inside an existing
 * transaction. This does not authorize an actor or acquire lifecycle locks.
 * Callers must serialize operations on the transaction and propagate SQL
 * failures so the outer transaction rolls back. Workers explicitly pass null.
 * Nothing in the production runtime uses this helper until journal rollout.
 */
export async function withMotionStatusActor<T>(
  transaction: Prisma.TransactionClient,
  actorUserId: string | null,
  operation: () => Promise<T>,
): Promise<T> {
  const actor = actorUserId === null ? "" : actorIdSchema.parse(actorUserId);
  const previous = await transaction.$queryRaw<Array<{ actor: string | null }>>`
    SELECT current_setting(${actorSetting}, true) AS actor
  `;
  await transaction.$queryRaw`
    SELECT set_config(${actorSetting}, ${actor}, true)
  `;

  let failed = false;
  try {
    return await operation();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await transaction.$queryRaw`
        SELECT set_config(${actorSetting}, ${previous[0]?.actor ?? ""}, true)
      `;
    } catch (error) {
      // A SQL failure aborts the transaction, including its local settings.
      // Do not replace the original failure with restoration's 25P02 error.
      if (!failed) throw error;
    }
  }
}
