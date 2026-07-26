import { z } from "zod";

import { t } from "@/lib/i18n";

/**
 * Client-side shape of the create-motion form. `clauseId` uses the empty
 * string as "no clause" because a native `<select>` cannot hold `null`.
 */
export const createMotionFormSchema = z
  .object({
    title: z.string().min(8, "Give the motion a descriptive title."),
    description: z.string().min(30, "Explain what is being decided."),
    motionType: z.enum(["TENANT_VOTING", "OWNER_VOTING"]),
    // The input is registered with `valueAsNumber`, so this stays a plain
    // number schema — `z.coerce` would widen the resolver's input type.
    quorumThreshold: z
      .number()
      .int()
      .min(1, "Quorum must be between 1 and 100.")
      .max(100, "Quorum must be between 1 and 100."),
    opensAt: z.string().min(1, "Choose when voting opens."),
    closesAt: z.string().min(1, "Choose when voting closes."),
    clauseId: z.string(),
    proposedText: z.string(),
  })
  .refine((values) => new Date(values.closesAt) > new Date(values.opensAt), {
    path: ["closesAt"],
    message: t.motions.form.errorClosesBeforeOpens,
  })
  .refine((values) => !values.clauseId || values.proposedText.trim().length > 0, {
    path: ["proposedText"],
    message: t.motions.form.errorProposedTextRequired,
  });

export type CreateMotionFormValues = z.infer<typeof createMotionFormSchema>;
