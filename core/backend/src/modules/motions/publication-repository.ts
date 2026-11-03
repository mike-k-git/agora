import type { PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS, InactiveUserError, isActiveLifecycleUser,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import { lockUserLifecyclesShared, withOrganizationMembershipLock } from "../memberships/coordination";
import { motionCatalogMetadataSelect, type MotionCatalogRecord } from "./catalog-repository";
import { validateMotionDraft } from "./draft-input";
import { withMotionStatusActor } from "./status-actor";

export class MotionPublicationConflictError extends Error {}
export interface MotionPublicationRepository {
  publish(actorUserId: string, motionId: string): Promise<MotionCatalogRecord | null>;
}

// Inactive candidate. Requires the separately reviewed SQL prototype under
// tests/fixtures, which is NOT a production migration or a runtime feature flag.
export function createMotionPublicationRepository(
  prisma: PrismaClient,
  options: { lifecycleTimeouts?: UserLifecycleTimeouts } = {},
): MotionPublicationRepository {
  return {
    async publish(actorUserId, motionId) {
      const identity = await prisma.motion.findUnique({ where: { id: motionId }, select: { organizationId: true } });
      if (!identity?.organizationId) return null;
      return withOrganizationMembershipLock(prisma, identity.organizationId, "shared", async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM motions WHERE id = ${motionId}::uuid FOR UPDATE
        `;
        if (locked.length === 0) return null;
        // Superset, deliberately unfiltered by validity dates. Future starts
        // can cross while locks wait. O stabilises supported membership writers;
        // D11 may end a row but never changes its retained account association.
        const candidates = await tx.$queryRaw<Array<{ userId: string }>>`
          SELECT DISTINCT user_id AS "userId" FROM memberships
          WHERE organization_id = ${identity.organizationId}::uuid AND user_id IS NOT NULL
        `;
        const users = await lockUserLifecyclesShared(tx, [actorUserId, ...candidates.map((row) => row.userId)]);
        if (!isActiveLifecycleUser(users.get(actorUserId))) throw new InactiveUserError();
        const authority = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM organization_admins WHERE user_id = ${actorUserId}::uuid
            AND organization_id = ${identity.organizationId}::uuid FOR SHARE
        `;
        if (authority.length === 0) return null;
        const current = await tx.motion.findUniqueOrThrow({ where: { id: motionId }, select: {
          ...motionCatalogMetadataSelect, clauseId: true, proposedClause: true, attachmentId: true,
          cancelReason: true, cancelledAt: true, cancelledByUserId: true,
          rosterSnapshot: { select: { motionId: true } }, _count: { select: { commands: true, statusTransitions: true } },
        } });
        if (current.organizationId !== identity.organizationId) return null;
        const evidence = () => tx.$queryRaw<Array<{ id: bigint; format: number | null }>>`
          SELECT id, publication_format AS format FROM motion_status_transitions
          WHERE motion_id = ${motionId}::uuid AND previous_status = 'DRAFT' AND new_status = 'PUBLISHED'
          ORDER BY id LIMIT 2
        `;
        if (current.status === "PUBLISHED") {
          const rows = await evidence();
          if (rows.length !== 1 || rows[0]!.format !== 1) throw new MotionPublicationConflictError();
          return current; // No clock, audience, notice or metadata rewrite on replay.
        }
        if (current.status !== "DRAFT" || current.clauseId !== null || current.proposedClause !== null || current.attachmentId !== null ||
            current.createdAt === null || current.updatedAt === null || current.cancelReason !== null || current.cancelledAt !== null || current.cancelledByUserId !== null ||
            current.rosterSnapshot !== null || current._count.commands !== 0 || current._count.statusTransitions !== 0) {
          throw new MotionPublicationConflictError();
        }
        try {
          const ratio = (value: typeof current.quorumThreshold) => {
            if (value === null || !value.isFinite() || value.decimalPlaces() > 4) throw new MotionPublicationConflictError();
            return value.toFixed(4);
          };
          const valid = validateMotionDraft({ organizationId: current.organizationId!,
            title: current.title!, description: current.description!, voteType: current.voteType!,
            quorumThreshold: ratio(current.quorumThreshold), passingThreshold: ratio(current.passingThreshold),
            opensAt: current.opensAt!, closesAt: current.closesAt!,
          });
          // Publication validates, but never silently repairs/trims stored text.
          if (valid.title !== current.title || valid.description !== current.description) throw new MotionPublicationConflictError();
        } catch { throw new MotionPublicationConflictError(); }
        await withMotionStatusActor(tx, actorUserId, () => tx.motion.update({ where: { id: motionId }, data: { status: "PUBLISHED" } }));
        const rows = await evidence();
        if (rows.length !== 1 || rows[0]!.format !== 1) throw new Error("Publication journal invariant failed");
        const transitionId = rows[0]!.id;
        const timing = await tx.$queryRaw<Array<{ valid: boolean }>>`
          SELECT (j.changed_at < m.opens_at AND m.closes_at - m.opens_at >= interval '30 minutes') AS valid
          FROM motions m JOIN motion_status_transitions j ON j.motion_id = m.id
          WHERE m.id = ${motionId}::uuid AND j.id = ${transitionId}
        `;
        if (timing[0]?.valid !== true) throw new MotionPublicationConflictError();
        await tx.$executeRaw`
          INSERT INTO notifications (id, recipient_membership_id, type, title, message, payload, created_at,
            publication_transition_id, publication_motion_id)
          SELECT gen_random_uuid(), r.membership_id, 'MOTION_PUBLISHED', 'Motion published',
            'A motion is available for reading.', jsonb_build_object('motionId', m.id), j.changed_at, j.id, m.id
          FROM motions m JOIN motion_status_transitions j ON j.motion_id = m.id
          CROSS JOIN LATERAL publication_candidate.recipients(m.id, j.changed_at) r
          WHERE m.id = ${motionId}::uuid AND j.id = ${transitionId}
        `;
        return tx.motion.findUniqueOrThrow({ where: { id: motionId }, select: motionCatalogMetadataSelect });
      }, options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS);
    },
  };
}
