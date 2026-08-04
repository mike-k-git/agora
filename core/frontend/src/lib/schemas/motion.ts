import { z } from "zod";

import type { CreateMotionAmendment } from "@/lib/api/types";
import { t } from "@/lib/i18n";

/**
 * What the motion would do to the bylaws, as the form holds it.
 *
 * The form keeps every field flat and uses `"none"` rather than a nullable
 * object, because native inputs cannot hold `null` and a discriminated union is
 * awkward to register field by field. `toAmendment` below narrows it back into
 * the shape the API takes, so the loose form state never leaves this module.
 */
export const AMENDMENT_KINDS = ["none", "amend", "repeal", "new"] as const;

export type AmendmentKind = (typeof AMENDMENT_KINDS)[number];

export const createMotionFormSchema = z
  .object({
    orgId: z.string().min(1, t.organization.errorRequired),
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
    amendmentKind: z.enum(AMENDMENT_KINDS),
    clauseId: z.string(),
    proposedText: z.string(),
    newClauseNumber: z.string(),
    newClauseTitle: z.string(),
  })
  .refine((values) => new Date(values.closesAt) > new Date(values.opensAt), {
    path: ["closesAt"],
    message: t.motions.form.errorClosesBeforeOpens,
  })
  .refine(
    (values) =>
      values.amendmentKind === "none" ||
      values.amendmentKind === "new" ||
      values.clauseId.length > 0,
    { path: ["clauseId"], message: t.motions.form.errorClauseRequired },
  )
  .refine(
    (values) =>
      values.amendmentKind === "none" ||
      values.amendmentKind === "repeal" ||
      values.proposedText.trim().length > 0,
    { path: ["proposedText"], message: t.motions.form.errorProposedTextRequired },
  )
  .refine(
    (values) =>
      values.amendmentKind !== "new" || values.newClauseNumber.trim().length > 0,
    { path: ["newClauseNumber"], message: t.motions.form.errorClauseNumberRequired },
  )
  .refine(
    (values) =>
      values.amendmentKind !== "new" || values.newClauseTitle.trim().length > 0,
    { path: ["newClauseTitle"], message: t.motions.form.errorClauseTitleRequired },
  );

export type CreateMotionFormValues = z.infer<typeof createMotionFormSchema>;

/** Narrows the flat form state into the amendment the API expects. */
export function toAmendment(
  values: CreateMotionFormValues,
): CreateMotionAmendment | null {
  switch (values.amendmentKind) {
    case "amend":
      return {
        kind: "amend",
        clauseId: values.clauseId,
        proposedText: values.proposedText,
      };
    case "repeal":
      return { kind: "repeal", clauseId: values.clauseId };
    case "new":
      return {
        kind: "new",
        clauseNumber: values.newClauseNumber.trim(),
        title: values.newClauseTitle.trim(),
        proposedText: values.proposedText,
      };
    default:
      return null;
  }
}
