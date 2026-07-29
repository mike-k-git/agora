import { z } from "zod";

import { parseBody, withScope } from "@/lib/api/handler";
import { createMotion, listMotions } from "@/lib/mock/store";

/**
 * The three shapes a change to the bylaws can take. A discriminated union
 * rather than loose optional fields, so "amend without wording" or "repeal with
 * wording" cannot be expressed at all.
 */
const amendmentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("amend"),
    clauseId: z.string().min(1),
    proposedText: z.string().min(1),
  }),
  z.object({ kind: z.literal("repeal"), clauseId: z.string().min(1) }),
  z.object({
    kind: z.literal("new"),
    clauseNumber: z.string().min(1),
    title: z.string().min(1),
    proposedText: z.string().min(1),
  }),
]);

const createMotionSchema = z.object({
  /** The building this motion belongs to — see `CreateMotionInput`. */
  orgId: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  motionType: z.enum(["TENANT_VOTING", "OWNER_VOTING"]),
  quorumThreshold: z.number().int().min(1).max(100),
  opensAt: z.string().min(1),
  closesAt: z.string().min(1),
  amendment: amendmentSchema.nullable(),
  publish: z.boolean(),
});

export async function GET(request: Request) {
  const scope =
    new URL(request.url).searchParams.get("scope") === "past" ? "past" : "active";
  return withScope((viewer) => listMotions(viewer, scope));
}

export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const { publish, ...input } = await parseBody(request, createMotionSchema);
    return createMotion(viewer, input, publish);
  });
}
