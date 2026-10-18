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

export interface ScheduledOpenRepository {
  listDueOpenCandidates(limit: number, after?: string): Promise<string[]>;
  prepareScheduledOpen(motionId: string): Promise<FreezeRosterResult | "skipped">;
}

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

class ScheduledOpenWindowEndedError extends Error {}

interface LockedMotion {
  id: string;
  organizationId: string | null;
  passingThreshold: Prisma.Decimal | null;
  quorumThreshold: Prisma.Decimal | null;
  status: string | null;
  voteType: string | null;
  opensAt: Date | null;
  closesAt: Date | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
  cancelledByUserId: string | null;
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
): MotionsRepository & ScheduledOpenRepository {
  const createId = options.createId ?? randomUUID;
  const lifecycleTimeouts =
    options.lifecycleTimeouts ?? DEFAULT_USER_LIFECYCLE_TIMEOUTS;

  async function freeze(input: { motionId: string; frozenAt?: Date }): Promise<FreezeRosterResult | "skipped"> {
      const scheduled = input.frozenAt === undefined;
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
        if (scheduled) return "skipped";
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
                   vote_type::text AS "voteType",
                   opens_at AS "opensAt", closes_at AS "closesAt",
                   cancel_reason AS "cancelReason", cancelled_at AS "cancelledAt",
                   cancelled_by_user_id AS "cancelledByUserId"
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
            if (scheduled) return "skipped";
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

          // Scheduled preparation samples the database clock after the motion
          // lock, not the discovery time or the configured opening time. Keep
          // the existing explicit freeze API's caller-supplied time unchanged.
          const frozenAt = input.frozenAt ?? (await transaction.$queryRaw<Array<{ now: Date }>>`
            SELECT date_trunc('milliseconds', clock_timestamp()) AS now
          `)[0]!.now;
          if (scheduled && (
            motion.opensAt === null || motion.closesAt === null ||
            motion.opensAt > frozenAt || motion.closesAt <= frozenAt ||
            motion.cancelReason !== null || motion.cancelledAt !== null || motion.cancelledByUserId !== null
          )) return "skipped";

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
                OR memberships.valid_from <= ${frozenAt}
              )
              AND (
                memberships.valid_to IS NULL
                OR memberships.valid_to > ${frozenAt}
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
                    OR memberships.valid_from <= ${frozenAt}
                  )
                  AND (
                    memberships.valid_to IS NULL
                    OR memberships.valid_to > ${frozenAt}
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

          // A lifecycle/user lock wait can consume the remaining window. The
          // motion lock still protects its schedule and cancellation metadata.
          if (scheduled) {
            const [window] = await transaction.$queryRaw<Array<{ ready: boolean }>>`
              SELECT opens_at <= ${frozenAt}::timestamptz
                AND closes_at > clock_timestamp() AS ready
              FROM motions WHERE id = ${motion.id}::uuid
            `;
            if (window?.ready !== true) return "skipped";
          }

          await transaction.motionRosterSnapshot.create({
            data: {
              motionId: motion.id,
              organizationId,
              passingThreshold,
              quorumBasis: "HEADCOUNT",
              quorumThreshold,
              frozenAt,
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
              nextAttemptAt: frozenAt,
              attemptCount: 0,
              createdAt: frozenAt,
            },
          });

          if (scheduled) {
            const [window] = await transaction.$queryRaw<Array<{ ready: boolean }>>`
              SELECT closes_at > clock_timestamp() AS ready
              FROM motions WHERE id = ${motion.id}::uuid
            `;
            // Throw rather than return: an insert/trigger wait may have used
            // the rest of the window, so both newly written artifacts roll back.
            if (window?.ready !== true) throw new ScheduledOpenWindowEndedError();
          }

          return "created";
        },
        lifecycleTimeouts,
      ).catch((error: unknown): "skipped" => {
        if (scheduled && error instanceof ScheduledOpenWindowEndedError) return "skipped";
        throw error;
      });
  }

  return {
    async freezeRosterAndEnqueueOpen(input) {
      const result = await freeze(input);
      if (result === "skipped") throw new InvalidFrozenRosterError("The motion is not ready to open");
      return result;
    },
    prepareScheduledOpen: (motionId) => freeze({ motionId }),
    async listDueOpenCandidates(limit, after) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          (after !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(after))) {
        throw new Error("Invalid scheduled OPEN discovery bounds");
      }
      const rows = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT motions.id FROM motions
        WHERE status = 'PUBLISHED'::motion_status
          AND opens_at <= clock_timestamp() AND closes_at > clock_timestamp()
          AND cancel_reason IS NULL AND cancelled_at IS NULL AND cancelled_by_user_id IS NULL
          AND (${after ?? null}::uuid IS NULL OR motions.id > ${after ?? null}::uuid)
          AND NOT EXISTS (SELECT 1 FROM motion_roster_snapshots WHERE motion_id = motions.id)
          AND NOT EXISTS (SELECT 1 FROM motion_commands WHERE motion_id = motions.id AND type = 'open'::motion_command_type)
        ORDER BY motions.id LIMIT ${limit}
      `;
      return rows.map(({ id }) => id);
    },
  };
}
