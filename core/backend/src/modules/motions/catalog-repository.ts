import { randomUUID } from "node:crypto";

import { Prisma, type MotionStatus, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  withActiveUserLifecycle,
  isActiveLifecycleUser, InactiveUserError, lockUserLifecycleShared,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { InvalidMotionDraftError, validateMotionDraft, validateMotionPatch, type DraftMotionInput, type DraftMotionPatch } from "./draft-input";
import { withOrganizationMembershipLock } from "../memberships/coordination";
import { hasMinimumUtcVotingWindow } from "./voting-window";

const metadata = {
  id: true, organizationId: true, title: true, description: true, status: true,
  voteType: true, quorumThreshold: true, passingThreshold: true,
  opensAt: true, closesAt: true, createdByUserId: true, createdAt: true, updatedAt: true,
  statusTransitions: {
    where: { previousStatus: "DRAFT", newStatus: "PUBLISHED" },
    orderBy: { id: "asc" }, take: 1, select: { changedAt: true },
  },
} satisfies Prisma.MotionSelect;

// Persistence record only; the accepted wire projection lives in catalog-metadata.ts.
export type MotionCatalogRecord = Prisma.MotionGetPayload<{ select: typeof metadata }>;
export const motionCatalogMetadataSelect = metadata;
export class MotionDraftConflictError extends Error {}
export interface MotionCatalogRepository {
  createDraft(actorUserId: string, input: DraftMotionInput): Promise<MotionCatalogRecord | null>;
  updateDraft(actorUserId: string, motionId: string, input: DraftMotionPatch): Promise<MotionCatalogRecord | null>;
  listVisible(actorUserId: string, organizationId: string, options?: {
    statuses?: readonly MotionStatus[]; limit?: number; afterId?: string; includeNext?: boolean;
  }): Promise<MotionCatalogRecord[] | null>;
  findVisible(actorUserId: string, motionId: string): Promise<MotionCatalogRecord | null>;
}

const actor = (userId: string): Prisma.UserWhereInput => ({ id: userId, anonymizedAt: null });
const admin = (userId: string): Prisma.OrganizationWhereInput => ({
  organizationAdmins: { some: { userId, user: actor(userId) } },
});
function organizationAccess(userId: string, sampledAt: Date): Prisma.OrganizationWhereInput {
  return { OR: [admin(userId), { memberships: { some: {
    userId, user: actor(userId),
    AND: [
      { OR: [{ validFrom: null }, { validFrom: { lte: sampledAt } }] },
      { OR: [{ validTo: null }, { validTo: { gt: sampledAt } }] },
    ],
  } } }] };
}
export function motionVisibility(userId: string, sampledAt: Date): Prisma.MotionWhereInput {
  return { OR: [
    { organization: admin(userId) },
    { status: { notIn: ["DRAFT", "IN_PROGRESS"] }, organization: organizationAccess(userId, sampledAt) },
  ] };
}

export function createMotionCatalogRepository(
  prisma: PrismaClient,
  options: { createId?: () => string; now?: () => Date; lifecycleTimeouts?: UserLifecycleTimeouts } = {},
): MotionCatalogRepository {
  const createId = options.createId ?? randomUUID;
  const now = options.now ?? (() => new Date());
  const timeouts = options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS;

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
    async updateDraft(actorUserId, motionId, input) {
      const patch = validateMotionPatch(input);
      const identity = await prisma.motion.findUnique({ where: { id: motionId }, select: { organizationId: true } });
      if (!identity?.organizationId) return null;
      // Existing-motion order: organisation boundary -> motion -> actor -> admin.
      // Never hold the actor while waiting for a motion that publication/freeze
      // may already hold while waiting for lifecycle locks.
      return withOrganizationMembershipLock(prisma, identity.organizationId, "shared", async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string; open: string | null; close: string | null }>>`
          SELECT id,
            to_char(opens_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS open,
            to_char(closes_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS close
          FROM motions WHERE id = ${motionId}::uuid FOR UPDATE
        `;
        if (!isActiveLifecycleUser(await lockUserLifecycleShared(tx, actorUserId))) throw new InactiveUserError();
        const authority = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM organization_admins WHERE user_id = ${actorUserId}::uuid
            AND organization_id = ${identity.organizationId}::uuid FOR SHARE
        `;
        if (authority.length === 0 || locked.length === 0) return null;
        const current = await tx.motion.findUniqueOrThrow({ where: { id: motionId }, select: {
          ...metadata, clauseId: true, proposedClause: true, attachmentId: true,
          cancelReason: true, cancelledAt: true, cancelledByUserId: true,
          rosterSnapshot: { select: { motionId: true } }, _count: { select: { statusTransitions: true, commands: true } },
        } });
        if (current.organizationId !== identity.organizationId) return null;
        if (current.status !== "DRAFT" || current.clauseId !== null || current.proposedClause !== null || current.attachmentId !== null ||
            current.createdAt === null || current.updatedAt === null || current.cancelReason !== null || current.cancelledAt !== null || current.cancelledByUserId !== null ||
            current.rosterSnapshot !== null || current._count.statusTransitions !== 0 || current._count.commands !== 0) {
          throw new MotionDraftConflictError();
        }
        const timestamp = (value: Date | string | undefined, stored: string | null) => value instanceof Date ? value.toISOString() : value ?? stored;
        const open = timestamp(patch.opensAt, locked[0]!.open), close = timestamp(patch.closesAt, locked[0]!.close);
        if (open === null || close === null || !hasMinimumUtcVotingWindow(open, close)) throw new InvalidMotionDraftError();
        // Supplied dates use the candidate's existing millisecond storage
        // conversion. Check that actual replacement against untouched DB tails,
        // too: a valid raw close must not truncate below a precise stored open.
        const storedOpen = patch.opensAt === undefined ? open : new Date(open).toISOString();
        const storedClose = patch.closesAt === undefined ? close : new Date(close).toISOString();
        if (!hasMinimumUtcVotingWindow(storedOpen, storedClose)) throw new InvalidMotionDraftError();
        const ratio = (value: Prisma.Decimal | null) => {
          if (value === null || !value.isFinite() || value.decimalPlaces() > 4) throw new InvalidMotionDraftError();
          return value.toFixed(4);
        };
        const merged = validateMotionDraft({
          organizationId: current.organizationId, title: patch.title ?? current.title,
          description: patch.description ?? current.description, voteType: patch.voteType ?? current.voteType,
          quorumThreshold: patch.quorumThreshold ?? ratio(current.quorumThreshold),
          passingThreshold: patch.passingThreshold ?? ratio(current.passingThreshold),
          opensAt: new Date(open), closesAt: new Date(close),
        } as DraftMotionInput);
        const data: Prisma.MotionUpdateInput = {};
        for (const key of ["title", "description", "voteType", "quorumThreshold", "passingThreshold", "opensAt", "closesAt"] as const) {
          if (patch[key] === undefined) continue;
          const previous = current[key], next = merged[key];
          // A millisecond-equal Date may still differ from a legacy DB value's
          // microsecond tail. If supplied, it must actually be written; treating
          // it as a no-op could leave a short stored window after validating the
          // requested (truncated) replacement as valid.
          const storedInstant = key === "opensAt" ? locked[0]!.open : key === "closesAt" ? locked[0]!.close : null;
          const hasStoredTail = storedInstant !== null && /[1-9]/u.test((/\.(\d+)Z$/u.exec(storedInstant)?.[1] ?? "").slice(3));
          const equal = previous instanceof Prisma.Decimal ? previous.equals(next as string)
            : previous instanceof Date && next instanceof Date ? previous.getTime() === next.getTime() && !hasStoredTail : previous === next;
          if (!equal) Object.assign(data, { [key]: next });
        }
        if (Object.keys(data).length === 0) return current;
        return tx.motion.update({ where: { id: motionId }, data: { ...data, updatedAt: now() }, select: metadata });
      }, timeouts);
    },
    async listVisible(actorUserId, organizationId, { statuses, limit = 50, afterId, includeNext = false } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("Motion catalog limit must be between 1 and 100");
      }
      const organization = await prisma.organization.findFirst({
        where: { id: organizationId, ...organizationAccess(actorUserId, now()) }, select: { id: true },
      });
      if (organization === null) return null;
      // Recheck access in the actual metadata query; a revocation between the
      // organization lookup and this statement must not expose draft content.
      return prisma.motion.findMany({
        where: {
          organizationId, ...(statuses === undefined ? {} : { status: { in: [...statuses] } }),
          ...(afterId === undefined ? {} : { id: { gt: afterId } }),
          AND: [motionVisibility(actorUserId, now())],
        },
        select: metadata, orderBy: { id: "asc" }, take: limit + (includeNext ? 1 : 0),
      });
    },
    findVisible(actorUserId, motionId) {
      return prisma.motion.findFirst({ where: { id: motionId, ...motionVisibility(actorUserId, now()) }, select: metadata });
    },
  };
}
