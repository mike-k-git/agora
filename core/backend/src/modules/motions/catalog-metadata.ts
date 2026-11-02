import { z } from "zod";

import type { Prisma } from "../../generated/prisma/client";
import type { MotionCatalogRecord } from "./catalog-repository";

export const motionRatioSchema = z.string().length(6).regex(/^(?:0\.[0-9]{4}|1\.0000)$/u);
export const motionMetadataSchema = z.object({
  id: z.uuid(), organizationId: z.uuid(), title: z.string().min(1).max(255), description: z.string().min(1),
  status: z.enum(["DRAFT", "IN_PROGRESS", "PUBLISHED", "OPEN", "SEAL_IN_PROGRESS", "SEAL_FAILED", "CLOSED_YES", "CLOSED_NO", "CANCELLED_NO_QUORUM", "CANCELLED_BY_ADMIN"]),
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
  quorumThreshold: motionRatioSchema,
  passingThreshold: motionRatioSchema.refine((value) => value !== "0.0000"),
  opensAt: z.iso.datetime(), closesAt: z.iso.datetime(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable(),
}).strict();

export type MotionMetadata = z.infer<typeof motionMetadataSchema>;

export class InvalidMotionMetadataError extends Error {
  constructor() {
    super("Stored motion metadata is invalid");
    this.name = "InvalidMotionMetadataError";
  }
}

function ratio(value: Prisma.Decimal | null): string | null {
  if (value === null) return null;
  if (!value.isFinite() || value.decimalPlaces() > 4) throw new InvalidMotionMetadataError();
  return value.toFixed(4);
}

function instant(value: Date | null): string | null {
  if (value === null) return null;
  if (!Number.isFinite(value.getTime())) throw new InvalidMotionMetadataError();
  return value.toISOString();
}

// Deliberate projection: no audit actor, ballots, turnout, outbox history,
// credentials or invented eligibility/profile metadata in these initial DTOs.
export function serializeMotionMetadata(record: MotionCatalogRecord): MotionMetadata {
  const parsed = motionMetadataSchema.safeParse({
    id: record.id, organizationId: record.organizationId,
    title: record.title, description: record.description, status: record.status, voteType: record.voteType,
    quorumThreshold: ratio(record.quorumThreshold), passingThreshold: ratio(record.passingThreshold),
    opensAt: instant(record.opensAt), closesAt: instant(record.closesAt),
    createdAt: instant(record.createdAt), updatedAt: instant(record.updatedAt),
    publishedAt: record.status === "DRAFT" || record.status === "IN_PROGRESS" ? null : instant(record.statusTransitions[0]?.changedAt ?? null),
  });
  if (!parsed.success || parsed.data.closesAt <= parsed.data.opensAt) throw new InvalidMotionMetadataError();
  return parsed.data;
}
