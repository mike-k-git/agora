import { z } from "zod";

import { hasMinimumVotingWindow } from "./voting-window";

const ratio = z.string().length(6).regex(/^(?:0\.[0-9]{4}|1\.0000)$/u);
const draft = z.object({
  organizationId: z.uuid().transform((id) => id.toLowerCase()),
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1),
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
