import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import type { MotionSummary } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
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

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return listMotions(viewer, scope);

    return proxyJson<MotionSummary[]>(
      `/motions?scope=${scope}`,
      await upstreamAuth(viewer),
    );
  });
}

export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const { publish, ...input } = await parseBody(request, createMotionSchema);
    if (mockDataEnabled()) return createMotion(viewer, input, publish);

    // `publish` decides whether the motion is created as a draft or announced
    // immediately, so it travels with the body rather than as a second call —
    // a created-then-published motion would be visible in between.
    return proxyJson<MotionSummary>("/motions", {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify({ ...input, publish }),
    });
  });
}
