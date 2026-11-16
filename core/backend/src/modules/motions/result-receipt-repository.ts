import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { withActiveUserLifecycle, type UserLifecycleTimeouts } from "../auth/user-lifecycle";
import { motionVisibility } from "./catalog-repository";

const evidence = {
  id: true,
  status: true,
  organizationId: true,
  decisionAggregate: { include: { sealCommand: { select: {
    motionId: true, type: true, status: true, providerTxHash: true,
  } } } },
  rosterSnapshot: { select: {
    organizationId: true, passingThreshold: true, quorumBasis: true, quorumThreshold: true,
    units: { take: 100_001, select: { unitId: true, weight: true } },
  } },
} satisfies Prisma.MotionSelect;

export type ResultEvidence = Prisma.MotionGetPayload<{ select: typeof evidence }>;
export type ResultTarget = { userId: string; motionId: string };
export type ReceiptTarget = ResultTarget & { unitId: string };

export function createResultReceiptRepository(
  prisma: PrismaClient,
  options: { lifecycleTimeouts?: UserLifecycleTimeouts; now?: () => Date } = {},
) {
  const now = options.now ?? (() => new Date());
  return {
    result: ({ userId, motionId }: ResultTarget) =>
      withActiveUserLifecycle(prisma, userId, (tx) => tx.motion.findFirst({
        where: { id: motionId, ...motionVisibility(userId, now()) }, select: evidence,
      }), options.lifecycleTimeouts),
    receiptUnits: ({ userId, motionId }: ResultTarget) =>
      withActiveUserLifecycle(prisma, userId, async (tx) => {
        const authorization = { userId };
        const row = await tx.motion.findFirst({
          where: {
            id: motionId,
            OR: [
              motionVisibility(userId, now()),
              { rosterSnapshot: { units: { some: { authorizations: { some: authorization } } } } },
            ],
          },
          select: {
            ...evidence,
            rosterSnapshot: { select: {
              ...evidence.rosterSnapshot.select,
              units: {
                ...evidence.rosterSnapshot.select.units,
                orderBy: { unitId: "asc" },
                select: {
                  ...evidence.rosterSnapshot.select.units.select,
                  authorizations: { where: authorization, take: 1, select: { id: true } },
                },
              },
            } },
          },
        });
        if (!row) return null;
        const unitIds = row.rosterSnapshot?.units
          .filter((unit) => unit.authorizations.length > 0)
          .map((unit) => unit.unitId) ?? [];
        return { row, unitIds };
      }, options.lifecycleTimeouts),
    receipt: ({ userId, motionId, unitId }: ReceiptTarget) =>
      withActiveUserLifecycle(prisma, userId, async (tx) => {
        const authority = await tx.motionRosterAuthorization.findFirst({
          where: { userId, rosterUnit: { motionId, unitId } }, select: { id: true },
        });
        if (!authority) return null;
        return tx.motion.findUnique({ where: { id: motionId }, select: evidence });
      }, options.lifecycleTimeouts),
  };
}

export type ResultReceiptRepository = ReturnType<typeof createResultReceiptRepository>;
