import { z } from "zod";

import { Prisma } from "../../generated/prisma/client";

export interface FrozenMotionOpenSnapshot {
  motionId: string;
  passingThreshold: Prisma.Decimal;
  quorumBasis: "HEADCOUNT";
  quorumThreshold: Prisma.Decimal;
  units: readonly {
    unitId: string;
    weight: Prisma.Decimal;
    authorizations: readonly { userId: string }[];
  }[];
}

export interface MotionOpenPayload {
  id: string;
  threshold: string;
  quorum_basis: "headcount";
  quorum_threshold: string;
  roster: Array<{ user_id: string; unit_id: string; weight: string }>;
}

export class InvalidMotionOpenSnapshotError extends Error {
  constructor() {
    super("The frozen motion snapshot cannot be serialized for OPEN");
    this.name = "InvalidMotionOpenSnapshotError";
  }
}

const uuid = z.uuid();

function canonicalId(value: string): string {
  if (!uuid.safeParse(value).success) throw new InvalidMotionOpenSnapshotError();
  return value.toLowerCase();
}

function decimal(
  value: Prisma.Decimal,
  minimum: "zero" | "positive",
  maximum?: number,
): string {
  if (
    !value.isFinite() ||
    value.decimalPlaces() > 4 ||
    (minimum === "zero" ? value.lessThan(0) : value.lessThanOrEqualTo(0)) ||
    (maximum !== undefined && value.greaterThan(maximum))
  ) {
    throw new InvalidMotionOpenSnapshotError();
  }
  return value.toFixed(4);
}

// Serialize only the durable snapshot: live memberships and erased-user state
// must never change a replay's roster. VMS applies its own subject tombstones.
export function serializeMotionOpen(
  snapshot: FrozenMotionOpenSnapshot,
): MotionOpenPayload {
  if (snapshot.quorumBasis !== "HEADCOUNT" || snapshot.units.length === 0) {
    throw new InvalidMotionOpenSnapshotError();
  }
  const payload: MotionOpenPayload = {
    id: canonicalId(snapshot.motionId),
    threshold: decimal(snapshot.passingThreshold, "positive", 1),
    quorum_basis: "headcount",
    quorum_threshold: decimal(snapshot.quorumThreshold, "zero", 1),
    roster: [],
  };
  const units = new Set<string>();
  for (const unit of snapshot.units) {
    const unitId = canonicalId(unit.unitId);
    if (units.has(unitId) || unit.authorizations.length === 0) {
      throw new InvalidMotionOpenSnapshotError();
    }
    units.add(unitId);
    const weight = decimal(unit.weight, "positive");
    const users = new Set<string>();
    for (const authorization of unit.authorizations) {
      const userId = canonicalId(authorization.userId);
      if (users.has(userId)) throw new InvalidMotionOpenSnapshotError();
      users.add(userId);
      payload.roster.push({ user_id: userId, unit_id: unitId, weight });
    }
  }
  payload.roster.sort(
    (left, right) =>
      left.unit_id.localeCompare(right.unit_id) ||
      left.user_id.localeCompare(right.user_id),
  );
  return payload;
}
