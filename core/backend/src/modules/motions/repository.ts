import { randomUUID } from "node:crypto";

import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";
import {
  lockUserLifecyclesShared,
  withOrganizationMembershipLock,
} from "../memberships/coordination";

export interface FreezeRosterInput {
  motionId: string;
  frozenAt: Date;
}

export type FreezeRosterResult = "created" | "existing";

export interface MotionsRepository {
  freezeRosterAndEnqueueOpen(
    input: FreezeRosterInput,
  ): Promise<FreezeRosterResult>;
}

export class InvalidFrozenRosterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidFrozenRosterError";
  }
}

interface LockedMotion {
  id: string;
  organizationId: string | null;
  passingThreshold: Prisma.Decimal | null;
  quorumThreshold: Prisma.Decimal | null;
  status: string | null;
  voteType: string | null;
}

interface CandidateUser {
  userId: string;
}

interface EligibleAuthorization {
  unitId: string;
  userId: string;
}

function canonicalPolicyDecimal(
  value: Prisma.Decimal | null,
  minimum: "zero" | "positive",
): string {
  const lowerBoundIsValid =
    value !== null && (minimum === "zero" ? value.greaterThanOrEqualTo(0) : value.greaterThan(0));
  if (
    value === null ||
    !value.isFinite() ||
    value.decimalPlaces() > 4 ||
    !lowerBoundIsValid ||
    value.greaterThan(1)
  ) {
    throw new InvalidFrozenRosterError(
      "The published motion has an invalid voting policy",
    );
  }
  return value.toFixed(4);
}

function groupRoster(rows: readonly EligibleAuthorization[]) {
  const units: Array<{
    unitId: string;
    weight: string;
    userIds: string[];
  }> = [];

  for (const row of rows) {
    const current = units.at(-1);
    if (current?.unitId === row.unitId) {
      current.userIds.push(row.userId);
    } else {
      units.push({ unitId: row.unitId, weight: "1.0000", userIds: [row.userId] });
    }
  }

  if (units.length === 0) {
    throw new InvalidFrozenRosterError(
      "The published motion has no eligible roster",
    );
  }
  return units;
}

export function createMotionsRepository(
  prisma: PrismaClient,
  options: {
    createId?: () => string;
    lifecycleTimeouts?: UserLifecycleTimeouts;
  } = {},
): MotionsRepository {
  const createId = options.createId ?? randomUUID;
  const lifecycleTimeouts =
    options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS;

  return {
    async freezeRosterAndEnqueueOpen(input) {
      const existing = await prisma.motionRosterSnapshot.findUnique({
        where: { motionId: input.motionId },
        select: { motionId: true },
      });
      if (existing !== null) {
        return "existing";
      }

      const identity = await prisma.motion.findUnique({
        where: { id: input.motionId },
        select: { organizationId: true },
      });
      if (identity === null || identity.organizationId === null) {
        throw new InvalidFrozenRosterError(
          "The motion does not belong to an organization",
        );
      }

      return withOrganizationMembershipLock(
        prisma,
        identity.organizationId,
        "shared",
        async (transaction) => {
          const motions = await transaction.$queryRaw<LockedMotion[]>`
            SELECT id,
                   organization_id AS "organizationId",
                   passing_threshold AS "passingThreshold",
                   quorum_threshold AS "quorumThreshold",
                   status::text AS status,
                   vote_type::text AS "voteType"
            FROM motions
            WHERE id = ${input.motionId}::uuid
            FOR UPDATE
          `;
          const motion = motions[0];
          if (
            motion === undefined ||
            motion.organizationId === null ||
            motion.organizationId !== identity.organizationId ||
            motion.status !== "PUBLISHED" ||
            (motion.voteType !== "OWNER_VOTING" &&
              motion.voteType !== "TENANT_VOTING")
          ) {
            throw new InvalidFrozenRosterError(
              "The motion is not ready to open",
            );
          }
          const organizationId = motion.organizationId;

          const concurrent = await transaction.motionRosterSnapshot.findUnique({
            where: { motionId: input.motionId },
            select: { motionId: true },
          });
          if (concurrent !== null) {
            return "existing";
          }

          const candidates = await transaction.$queryRaw<CandidateUser[]>`
            SELECT DISTINCT memberships.user_id AS "userId"
            FROM memberships
            INNER JOIN units
              ON units.id = memberships.unit_id
             AND units.organization_id = memberships.organization_id
            WHERE memberships.organization_id = ${organizationId}::uuid
              AND memberships.user_id IS NOT NULL
              AND (
                memberships.valid_from IS NULL
                OR memberships.valid_from <= ${input.frozenAt}
              )
              AND (
                memberships.valid_to IS NULL
                OR memberships.valid_to > ${input.frozenAt}
              )
            ORDER BY memberships.user_id
          `;
          await lockUserLifecyclesShared(
            transaction,
            candidates.map(({ userId }) => userId),
          );

          const authorizations =
            await transaction.$queryRaw<EligibleAuthorization[]>`
              WITH active_memberships AS (
                SELECT DISTINCT
                       memberships.unit_id,
                       memberships.user_id,
                       memberships.type
                FROM memberships
                INNER JOIN units
                  ON units.id = memberships.unit_id
                 AND units.organization_id = memberships.organization_id
                INNER JOIN users
                  ON users.id = memberships.user_id
                 AND users.anonymized_at IS NULL
                WHERE memberships.organization_id = ${organizationId}::uuid
                  AND (
                    memberships.valid_from IS NULL
                    OR memberships.valid_from <= ${input.frozenAt}
                  )
                  AND (
                    memberships.valid_to IS NULL
                    OR memberships.valid_to > ${input.frozenAt}
                  )
              ),
              active_units AS (
                SELECT unit_id
                FROM active_memberships
                GROUP BY unit_id
                HAVING bool_or(type = 'OWNER'::membership_type)
              )
              SELECT memberships.unit_id AS "unitId",
                     memberships.user_id AS "userId"
              FROM active_memberships AS memberships
              INNER JOIN active_units USING (unit_id)
              WHERE (
                  ${motion.voteType} = 'OWNER_VOTING'
                  AND memberships.type = 'OWNER'::membership_type
                ) OR (
                  ${motion.voteType} = 'TENANT_VOTING'
                  AND (
                    memberships.type = 'TENANT'::membership_type
                    OR (
                      memberships.type = 'OWNER'::membership_type
                      AND NOT EXISTS (
                        SELECT 1
                        FROM active_memberships AS tenants
                        WHERE tenants.unit_id = memberships.unit_id
                          AND tenants.type = 'TENANT'::membership_type
                      )
                    )
                  )
                )
              ORDER BY memberships.unit_id, memberships.user_id
            `;
          const units = groupRoster(authorizations);
          const passingThreshold = canonicalPolicyDecimal(
            motion.passingThreshold,
            "positive",
          );
          const quorumThreshold = canonicalPolicyDecimal(
            motion.quorumThreshold,
            "zero",
          );

          await transaction.motionRosterSnapshot.create({
            data: {
              motionId: motion.id,
              organizationId,
              passingThreshold,
              quorumBasis: "HEADCOUNT",
              quorumThreshold,
              frozenAt: input.frozenAt,
              units: {
                create: units.map((unit) => ({
                  id: createId(),
                  unitId: unit.unitId,
                  weight: unit.weight,
                  authorizations: {
                    create: unit.userIds.map((userId) => ({
                      id: createId(),
                      userId,
                    })),
                  },
                })),
              },
            },
          });
          await transaction.motionCommand.create({
            data: {
              id: createId(),
              motionId: motion.id,
              type: "OPEN",
              status: "PENDING",
              nextAttemptAt: input.frozenAt,
              attemptCount: 0,
              createdAt: input.frozenAt,
            },
          });

          return "created";
        },
        lifecycleTimeouts,
      );
    },
  };
}
