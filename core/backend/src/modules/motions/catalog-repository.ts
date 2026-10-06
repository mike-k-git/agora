import { randomUUID } from "node:crypto";

import { Prisma, type MotionStatus, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  withActiveUserLifecycle,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { validateMotionDraft, type DraftMotionInput } from "./draft-input";

const metadata = {
  id: true, organizationId: true, title: true, description: true, status: true,
  voteType: true, quorumThreshold: true, passingThreshold: true,
  opensAt: true, closesAt: true, createdByUserId: true, createdAt: true, updatedAt: true,
} satisfies Prisma.MotionSelect;

// Persistence record only. Wire DTOs/decimal/date serializers await #157 review.
export type MotionCatalogRecord = Prisma.MotionGetPayload<{ select: typeof metadata }>;
export interface MotionCatalogRepository {
  createDraft(actorUserId: string, input: DraftMotionInput): Promise<MotionCatalogRecord | null>;
  listVisible(actorUserId: string, organizationId: string, options?: {
    statuses?: readonly MotionStatus[]; limit?: number;
  }): Promise<MotionCatalogRecord[] | null>;
  findVisible(actorUserId: string, motionId: string): Promise<MotionCatalogRecord | null>;
}

export function createMotionCatalogRepository(
  prisma: PrismaClient,
  options: { createId?: () => string; now?: () => Date; lifecycleTimeouts?: UserLifecycleTimeouts } = {},
): MotionCatalogRepository {
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? (() => new Date());
  const timeouts = options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS;
  const actor = (userId: string): Prisma.UserWhereInput => ({ id: userId, anonymizedAt: null });
  const admin = (userId: string): Prisma.OrganizationWhereInput => ({
    organizationAdmins: { some: { userId, user: actor(userId) } },
  });
  function organizationAccess(userId: string): Prisma.OrganizationWhereInput {
    const sampledAt = now();
    return { OR: [admin(userId), { memberships: { some: {
      userId, user: actor(userId),
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: sampledAt } }] },
        { OR: [{ validTo: null }, { validTo: { gt: sampledAt } }] },
      ],
    } } }] };
  }
  function visibility(userId: string): Prisma.MotionWhereInput {
    return { OR: [
      { organization: admin(userId) },
      { status: { notIn: ["DRAFT", "IN_PROGRESS"] }, organization: organizationAccess(userId) },
    ] };
  }

  return {
    async createDraft(actorUserId, input) {
      const validated = validateMotionDraft(input);
      return withActiveUserLifecycle(prisma, actorUserId, async (tx) => {
        // Lock the active actor before the admin row, matching erasure's order.
        // Authority is sampled after waiting, inside the insert transaction.
        const authority = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM organization_admins
          WHERE user_id = ${actorUserId}::uuid
            AND organization_id = ${validated.organizationId}::uuid
          FOR SHARE
        `;
        if (authority.length === 0) return null;
        const createdAt = now();
        return tx.motion.create({
          data: { id: createId(), ...validated, status: "DRAFT", createdByUserId: actorUserId, createdAt, updatedAt: createdAt },
          select: metadata,
        });
      }, timeouts);
    },
    async listVisible(actorUserId, organizationId, { statuses, limit = 50 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("Motion catalog limit must be between 1 and 100");
      }
      const organization = await prisma.organization.findFirst({
        where: { id: organizationId, ...organizationAccess(actorUserId) }, select: { id: true },
      });
      if (organization === null) return null;
      // Recheck access in the actual metadata query; a revocation between the
      // organization lookup and this statement must not expose draft content.
      return prisma.motion.findMany({
        where: {
          organizationId, ...(statuses === undefined ? {} : { status: { in: [...statuses] } }),
          AND: [visibility(actorUserId)],
        },
        select: metadata, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: limit,
      });
    },
    findVisible(actorUserId, motionId) {
      return prisma.motion.findFirst({ where: { id: motionId, ...visibility(actorUserId) }, select: metadata });
    },
  };
}
