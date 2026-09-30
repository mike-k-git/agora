import { randomUUID } from "node:crypto";

import {
  Prisma,
  type PrismaClient,
  type MotionRosterSnapshot,
} from "../../generated/prisma/client";
import {
  DEFAULT_USER_LIFECYCLE_TIMEOUTS,
  isActiveLifecycleUser,
  withUserLifecycleLocks,
  type UserLifecycleTimeouts,
} from "../auth/user-lifecycle";

export interface FrozenRosterUnitInput {
  unitId: string;
  weight: string;
  userIds: readonly string[];
}

export interface FreezeRosterInput {
  motionId: string;
  organizationId: string;
  passingThreshold: string;
  quorumThreshold: string;
  frozenAt: Date;
  units: readonly FrozenRosterUnitInput[];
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

export class InactiveRosterUserError extends Error {
  constructor() {
    super("The frozen roster contains a missing or inactive user");
    this.name = "InactiveRosterUserError";
  }
}

export class MotionOpenConflictError extends Error {
  constructor() {
    super("The motion already has a different frozen open payload");
    this.name = "MotionOpenConflictError";
  }
}

type StoredSnapshot = MotionRosterSnapshot & {
  units: Array<{
    unitId: string;
    weight: Prisma.Decimal;
    authorizations: Array<{ userId: string }>;
  }>;
};

const snapshotInclude = {
  units: {
    select: {
      unitId: true,
      weight: true,
      authorizations: { select: { userId: true } },
    },
  },
} as const;

function canonicalDecimal(value: string): string {
  try {
    const decimal = new Prisma.Decimal(value);
    if (!decimal.isFinite() || decimal.decimalPlaces() > 4) {
      throw new Error("decimal must be finite and have at most four places");
    }
    return decimal.toFixed(4);
  } catch (error) {
    throw new InvalidFrozenRosterError(`Invalid decimal value: ${String(error)}`);
  }
}

function matchesStoredDecimal(
  stored: Prisma.Decimal | null,
  canonical: string,
): boolean {
  return (
    stored !== null &&
    stored.isFinite() &&
    stored.decimalPlaces() <= 4 &&
    stored.equals(canonical)
  );
}

function normalizedInput(input: FreezeRosterInput) {
  if (input.units.length === 0) {
    throw new InvalidFrozenRosterError("A frozen roster must contain at least one unit");
  }

  const seenUnits = new Set<string>();
  const units = input.units.map((unit) => {
    if (seenUnits.has(unit.unitId)) {
      throw new InvalidFrozenRosterError("A frozen roster cannot repeat a unit");
    }
    seenUnits.add(unit.unitId);

    const userIds = [...new Set(unit.userIds)].sort();
    if (userIds.length === 0) {
      throw new InvalidFrozenRosterError(
        "Every frozen roster unit requires an authorization",
      );
    }

    return {
      unitId: unit.unitId,
      weight: canonicalDecimal(unit.weight),
      userIds,
    };
  });

  units.sort((left, right) => left.unitId.localeCompare(right.unitId));
  return {
    ...input,
    passingThreshold: canonicalDecimal(input.passingThreshold),
    quorumThreshold: canonicalDecimal(input.quorumThreshold),
    units,
  };
}

function matchesSnapshot(
  snapshot: StoredSnapshot,
  input: ReturnType<typeof normalizedInput>,
): boolean {
  const units = snapshot.units
    .map((unit) => ({
      unitId: unit.unitId,
      weight: unit.weight.toFixed(4),
      userIds: unit.authorizations.map(({ userId }) => userId).sort(),
    }))
    .sort((left, right) => left.unitId.localeCompare(right.unitId));

  return (
    snapshot.organizationId === input.organizationId &&
    snapshot.passingThreshold.toFixed(4) === input.passingThreshold &&
    snapshot.quorumBasis === "HEADCOUNT" &&
    snapshot.quorumThreshold.toFixed(4) === input.quorumThreshold &&
    JSON.stringify(units) === JSON.stringify(input.units)
  );
}

function assertMatchingSnapshot(
  snapshot: StoredSnapshot,
  input: ReturnType<typeof normalizedInput>,
): FreezeRosterResult {
  if (!matchesSnapshot(snapshot, input)) {
    throw new MotionOpenConflictError();
  }
  return "existing";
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
    async freezeRosterAndEnqueueOpen(rawInput) {
      const input = normalizedInput(rawInput);
      const existing = await prisma.motionRosterSnapshot.findUnique({
        where: { motionId: input.motionId },
        include: snapshotInclude,
      });
      if (existing !== null) {
        return assertMatchingSnapshot(existing, input);
      }

      const userIds = input.units.flatMap((unit) => unit.userIds);
      return withUserLifecycleLocks(
        prisma,
        userIds,
        async (transaction, users) => {
          for (const userId of userIds) {
            if (!isActiveLifecycleUser(users.get(userId))) {
              throw new InactiveRosterUserError();
            }
          }

          const motions = await transaction.$queryRaw<
            Array<{
              id: string;
              organizationId: string | null;
              passingThreshold: Prisma.Decimal | null;
              quorumThreshold: Prisma.Decimal | null;
              status: string | null;
            }>
          >`
            SELECT id
                 , organization_id AS "organizationId"
                 , passing_threshold AS "passingThreshold"
                 , quorum_threshold AS "quorumThreshold"
                 , status::text AS status
            FROM motions
            WHERE id = ${input.motionId}::uuid
            FOR UPDATE
          `;
          const motion = motions[0];
          if (motion === undefined) {
            throw new InvalidFrozenRosterError("The motion does not exist");
          }
          if (
            motion.status !== "PUBLISHED" ||
            motion.organizationId !== input.organizationId ||
            !matchesStoredDecimal(
              motion.passingThreshold,
              input.passingThreshold,
            ) ||
            !matchesStoredDecimal(motion.quorumThreshold, input.quorumThreshold)
          ) {
            throw new InvalidFrozenRosterError(
              "The frozen open policy does not match the published motion",
            );
          }

          const concurrent = await transaction.motionRosterSnapshot.findUnique({
            where: { motionId: input.motionId },
            include: snapshotInclude,
          });
          if (concurrent !== null) {
            return assertMatchingSnapshot(concurrent, input);
          }

          await transaction.motionRosterSnapshot.create({
            data: {
              motionId: input.motionId,
              organizationId: input.organizationId,
              passingThreshold: input.passingThreshold,
              quorumBasis: "HEADCOUNT",
              quorumThreshold: input.quorumThreshold,
              frozenAt: input.frozenAt,
              units: {
                create: input.units.map((unit) => ({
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
              motionId: input.motionId,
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
