import { z } from "zod";

import { toDateTimeLocalValue } from "@/lib/format";
import type { Dictionary } from "@/lib/i18n";

/**
 * The motion contract with Core: `core/backend/docs/motion-frontend-handoff.md`.
 *
 * Core stores thresholds as four-decimal ratio strings and dates as UTC ISO
 * strings. The form holds percentages and local times, and every conversion is
 * here, so nothing else can round a threshold or shift a date.
 */

/* ------------------------------------------------------------------ */
/* Thresholds: percent <-> ratio, without floats                       */
/* ------------------------------------------------------------------ */

const PERCENT_PATTERN = /^\d{1,3}(?:\.\d{1,2})?$/;

/** "12.5" -> 1250, or null when it is not a percentage from 0 to 100. */
function percentToHundredths(percent: string): number | null {
  const value = percent.trim();
  if (!PERCENT_PATTERN.test(value)) return null;

  const [whole, fraction = ""] = value.split(".");
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return hundredths <= 10_000 ? hundredths : null;
}

/** "50" -> "0.5000". Null for anything that is not an exact percentage. */
export function percentToRatio(percent: string): string | null {
  const hundredths = percentToHundredths(percent);
  if (hundredths === null) return null;
  return hundredths === 10_000 ? "1.0000" : `0.${String(hundredths).padStart(4, "0")}`;
}

/** What a passing threshold means in practice, for the hint under the field. */
export type PassingConsequence = "belowHalf" | "tie" | "majority" | "unanimous";

/**
 * A motion passes when Yes >= threshold x (Yes + No) (VMS, `outcome.py`). Below one
 * half that lets a motion pass with more No than Yes, at one half a tie passes, above
 * it a tie fails, and at 100 one No fails it. Null while the value is not a valid
 * threshold: the field's own error speaks then.
 */
export function passingConsequence(percent: string): PassingConsequence | null {
  const hundredths = percentToHundredths(percent);
  if (hundredths === null || hundredths === 0) return null;
  if (hundredths < 5_000) return "belowHalf";
  if (hundredths === 5_000) return "tie";
  return hundredths < 10_000 ? "majority" : "unanimous";
}

/** "0.5000" -> "50". Every four-decimal ratio is an exact percentage. */
export function ratioToPercent(ratio: string): string {
  const hundredths = Number(ratio.replace(".", ""));
  const whole = Math.floor(hundredths / 100);
  const fraction = String(hundredths % 100).padStart(2, "0").replace(/0+$/, "");
  return fraction === "" ? String(whole) : `${whole}.${fraction}`;
}

/* ------------------------------------------------------------------ */
/* Dates and the voting window                                         */
/* ------------------------------------------------------------------ */

export const MINIMUM_VOTING_WINDOW_MS = 30 * 60 * 1000;

/** The value of a `datetime-local` input -> UTC ISO, or null when it is not a date. */
export function localToUtcIso(local: string): string | null {
  const time = new Date(local).getTime();
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** UTC ISO -> the value a `datetime-local` input shows, in the viewer's zone. */
export function utcIsoToLocal(iso: string): string {
  return toDateTimeLocalValue(new Date(iso));
}

/** Exactly 30 minutes passes and 29:59.999 fails, as in Core. Never extended. */
export function hasMinimumVotingWindow(opensAt: string, closesAt: string): boolean {
  const difference = Date.parse(closesAt) - Date.parse(opensAt);
  return Number.isFinite(difference) && difference >= MINIMUM_VOTING_WINDOW_MS;
}

/* ------------------------------------------------------------------ */
/* The form                                                            */
/* ------------------------------------------------------------------ */

/** Core's own text rule: PostgreSQL cannot store U+0000. */
const hasNoNul = (value: string) => !value.includes("\u0000");

export const motionDraftFormSchema = (t: Dictionary) =>
  z
    .object({
      /** Required: a motion belongs to one building, chosen by the viewer. */
      orgId: z.string().min(1, t.organization.errorRequired),
      /** Required: what the list and the notices name the motion by. */
      title: z
        .string()
        .trim()
        .min(1, t.motions.form.errorTitleRequired)
        .max(255, t.motions.form.errorTitleTooLong)
        .refine(hasNoNul, t.motions.form.errorInvalidText),
      /** Required: what is being decided. */
      description: z
        .string()
        .trim()
        .min(1, t.motions.form.errorDescriptionRequired)
        .refine(hasNoNul, t.motions.form.errorInvalidText),
      /** Required: decides who may vote. */
      voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
      /** Required: a share of the weight that must take part. 0 is allowed. */
      quorumPercent: z.string(),
      /** Required: the YES share that passes. It cannot be 0. */
      passingPercent: z.string(),
      /** Required: when voting opens, in the viewer's zone. */
      opensAt: z.string().min(1, t.motions.form.errorDateRequired),
      /** Required: when voting closes, in the viewer's zone. */
      closesAt: z.string().min(1, t.motions.form.errorDateRequired),
    })
    .superRefine((values, context) => {
      const issue = (path: string, message: string) =>
        context.addIssue({ code: "custom", path: [path], message });

      if (percentToRatio(values.quorumPercent) === null) {
        issue("quorumPercent", t.motions.form.errorPercent);
      }

      const passing = percentToRatio(values.passingPercent);
      if (passing === null) issue("passingPercent", t.motions.form.errorPercent);
      else if (passing === "0.0000") issue("passingPercent", t.motions.form.errorPassingZero);

      const opensAt = localToUtcIso(values.opensAt);
      const closesAt = localToUtcIso(values.closesAt);
      if (values.opensAt !== "" && opensAt === null) {
        issue("opensAt", t.motions.form.errorDateRequired);
      }
      if (values.closesAt !== "" && closesAt === null) {
        issue("closesAt", t.motions.form.errorDateRequired);
      }
      if (opensAt && closesAt && !hasMinimumVotingWindow(opensAt, closesAt)) {
        issue("closesAt", t.motions.form.errorWindowTooShort);
      }
    });

export type MotionDraftFormValues = z.infer<ReturnType<typeof motionDraftFormSchema>>;

/* ------------------------------------------------------------------ */
/* Core DTOs                                                           */
/* ------------------------------------------------------------------ */

const coreRatioSchema = z.string().regex(/^(?:0\.\d{4}|1\.0000)$/);

/** The one metadata DTO of create, save, read, page item and publish. */
export const coreMotionSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.enum([
    "DRAFT",
    "IN_PROGRESS",
    "PUBLISHED",
    "OPEN",
    "SEAL_IN_PROGRESS",
    "SEAL_FAILED",
    "CLOSED_YES",
    "CLOSED_NO",
    "CANCELLED_NO_QUORUM",
    "CANCELLED_BY_ADMIN",
  ]),
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
  quorumThreshold: coreRatioSchema,
  passingThreshold: coreRatioSchema,
  opensAt: z.string(),
  closesAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  publishedAt: z.string().nullable(),
});

export type CoreMotion = z.infer<typeof coreMotionSchema>;

export const coreMotionPageSchema = z.object({
  items: z.array(coreMotionSchema),
  nextCursor: z.string().nullable(),
});

const coreDraftFields = {
  title: z.string(),
  description: z.string(),
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
  quorumThreshold: coreRatioSchema,
  passingThreshold: coreRatioSchema,
  opensAt: z.string(),
  closesAt: z.string(),
};

/** `POST /motions`. Strict: no publish flag, no amendment, nothing else. */
export const coreMotionCreateBodySchema = z
  .object({ organizationId: z.string(), ...coreDraftFields })
  .strict();

export type CoreMotionCreateBody = z.infer<typeof coreMotionCreateBodySchema>;

/** `PATCH /motions/:id`: a nonempty subset, and never the organization. */
export const coreMotionPatchBodySchema = z
  .object(coreDraftFields)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0);

export type CoreMotionPatchBody = z.infer<typeof coreMotionPatchBodySchema>;

/** The list scopes Core serves. `drafts` is for administrators only. */
export const motionScopeSchema = z.enum(["drafts", "active", "past"]);

export type MotionScope = z.infer<typeof motionScopeSchema>;

/* ------------------------------------------------------------------ */
/* What the screens read                                               */
/* ------------------------------------------------------------------ */

export const motionViewSchema = z.object({
  /** Required: links, and reading a motion back after a lost response. */
  id: z.string(),
  /** Required: names the building in the form and on the card. */
  orgId: z.string(),
  /** Optional: Core does not send it, so it comes from the session when known. */
  orgName: z.string().nullable(),
  /** Required: the heading. */
  title: z.string(),
  /** Required: what is being decided. */
  description: z.string(),
  /** Required: decides the badge and which actions exist. */
  status: coreMotionSchema.shape.status,
  /** Required: who may vote. */
  voteType: z.enum(["OWNER_VOTING", "TENANT_VOTING"]),
  /** Required: shown as an exact percentage. */
  quorumPercent: z.string(),
  /** Required: shown as an exact percentage. */
  passingPercent: z.string(),
  /** Required: the schedule. */
  opensAt: z.string(),
  /** Required: the schedule. */
  closesAt: z.string(),
  /** Optional: null for a draft, and possibly for an old publication. */
  publishedAt: z.string().nullable(),
  /** Required: only a DRAFT accepts edits, and only a DRAFT can be published. */
  isEditableDraft: z.boolean(),
});

export type MotionView = z.infer<typeof motionViewSchema>;

export type MotionPageView = { items: MotionView[]; nextCursor: string | null };

/* ------------------------------------------------------------------ */
/* Mappers                                                             */
/* ------------------------------------------------------------------ */

/**
 * Core DTO -> what the screens read. Fields Core does not send (votes, turnout,
 * eligibility, results) are absent on purpose, so a screen cannot show a zero
 * for something nobody counted.
 */
export function toMotionView(motion: CoreMotion, orgName: string | null): MotionView {
  return {
    id: motion.id,
    orgId: motion.organizationId,
    orgName,
    title: motion.title,
    description: motion.description,
    status: motion.status,
    voteType: motion.voteType,
    quorumPercent: ratioToPercent(motion.quorumThreshold),
    passingPercent: ratioToPercent(motion.passingThreshold),
    opensAt: motion.opensAt,
    closesAt: motion.closesAt,
    publishedAt: motion.publishedAt,
    isEditableDraft: motion.status === "DRAFT",
  };
}

export function toMotionPageView(
  page: z.infer<typeof coreMotionPageSchema>,
  orgName: string | null,
): MotionPageView {
  return {
    items: page.items.map((motion) => toMotionView(motion, orgName)),
    nextCursor: page.nextCursor,
  };
}

/** Fills the form from a saved draft. */
export function toMotionDraftFormValues(motion: MotionView): MotionDraftFormValues {
  return {
    orgId: motion.orgId,
    title: motion.title,
    description: motion.description,
    voteType: motion.voteType,
    quorumPercent: motion.quorumPercent,
    passingPercent: motion.passingPercent,
    opensAt: utcIsoToLocal(motion.opensAt),
    closesAt: utcIsoToLocal(motion.closesAt),
  };
}

/** Throws on a value the form schema should have refused: never sends a guess. */
function toCoreDraftFields(values: MotionDraftFormValues) {
  const quorumThreshold = percentToRatio(values.quorumPercent);
  const passingThreshold = percentToRatio(values.passingPercent);
  const opensAt = localToUtcIso(values.opensAt);
  const closesAt = localToUtcIso(values.closesAt);
  if (!quorumThreshold || !passingThreshold || !opensAt || !closesAt) {
    throw new Error("The motion form was not validated.");
  }

  return {
    title: values.title,
    description: values.description,
    voteType: values.voteType,
    quorumThreshold,
    passingThreshold,
    opensAt,
    closesAt,
  };
}

/** Validated form -> the body of `POST /motions`. */
export function toCoreMotionCreateBody(values: MotionDraftFormValues): CoreMotionCreateBody {
  return { organizationId: values.orgId, ...toCoreDraftFields(values) };
}

/**
 * Validated form -> the body of `PATCH /motions/:id`: only what changed, so a
 * title edit cannot overwrite a colleague's new schedule. Null when nothing did,
 * because Core refuses an empty body. The building is not editable, and a date is
 * compared as the form shows it, so seconds the form cannot display are kept.
 */
export function toCoreMotionPatchBody(
  values: MotionDraftFormValues,
  original: MotionView,
): CoreMotionPatchBody | null {
  const next = toCoreDraftFields(values);
  const before = toMotionDraftFormValues(original);
  const body: CoreMotionPatchBody = {};

  if (values.title !== before.title) body.title = next.title;
  if (values.description !== before.description) body.description = next.description;
  if (values.voteType !== before.voteType) body.voteType = next.voteType;
  if (next.quorumThreshold !== percentToRatio(before.quorumPercent)) {
    body.quorumThreshold = next.quorumThreshold;
  }
  if (next.passingThreshold !== percentToRatio(before.passingPercent)) {
    body.passingThreshold = next.passingThreshold;
  }
  if (values.opensAt !== before.opensAt) body.opensAt = next.opensAt;
  if (values.closesAt !== before.closesAt) body.closesAt = next.closesAt;

  return Object.keys(body).length > 0 ? body : null;
}
