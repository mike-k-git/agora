import { z } from "zod";

import { hasMinimumVotingWindow } from "./voting-window";
import { motionDraftTitle, motionDraftDescription } from "./draft-text";

const ratio = z.string().length(6).regex(/^(?:0\.[0-9]{4}|1\.0000)$/u);
const draft = z.object({
  organizationId: z.uuid().transform((id) => id.toLowerCase()),
  title: motionDraftTitle,
  description: motionDraftDescription,
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
  quorumThreshold: ratio,
  passingThreshold: ratio.refine((value) => value !== "0.0000"),
  opensAt: z.date(),
  closesAt: z.date(),
}).strict().refine((value) => hasMinimumVotingWindow(value.opensAt, value.closesAt));

// Core-domain input: Date objects/ratio strings, not an approved HTTP schema.
// Publication will separately require a valid future voting window. Historical
// dates on an unpublished draft do not silently publish or open anything.
export type DraftMotionInput = z.input<typeof draft>;
export type ValidatedDraftMotionInput = z.output<typeof draft>;

// Keep HTTP fractional tails until the locked merged-window check. Direct
// domain callers may supply Dates; neither variant accepts null/extra fields.
const patch = z.object({
  title: motionDraftTitle.optional(),
  description: motionDraftDescription.optional(),
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]).optional(),
  quorumThreshold: ratio.optional(),
  passingThreshold: ratio.refine((value) => value !== "0.0000").optional(),
  opensAt: z.union([z.date(), z.iso.datetime()]).optional(),
  closesAt: z.union([z.date(), z.iso.datetime()]).optional(),
}).strict().refine((value) => Object.values(value).some((field) => field !== undefined));
export type DraftMotionPatch = z.input<typeof patch>;

export function validateMotionPatch(input: DraftMotionPatch): z.output<typeof patch> {
  const parsed = patch.safeParse(input);
  if (!parsed.success) throw new InvalidMotionDraftError();
  return parsed.data;
}

export class InvalidMotionDraftError extends Error {
  constructor() {
    super("The motion draft is invalid");
    this.name = "InvalidMotionDraftError";
  }
}

export function validateMotionDraft(input: DraftMotionInput): ValidatedDraftMotionInput {
  const parsed = draft.safeParse(input);
  if (!parsed.success) throw new InvalidMotionDraftError();
  return parsed.data;
}
