import { z } from "zod";

import type { Dictionary } from "@/lib/i18n";

/**
 * Editing one's name, on Core's contract (`core/backend/docs/self-profile.md`).
 *
 * Core stores a first and a last name and serves a combined `name` beside them. The
 * screen edits the stored parts and never splits a display name.
 */

const MAX_NAME_PART = 255;

/** Counted the way Core counts: code points, so an emoji is one character. */
function isNamePart(value: string): boolean {
  const length = Array.from(value).length;
  return value.isWellFormed() && !value.includes("\0") && length >= 1 && length <= MAX_NAME_PART;
}

const namePart = z.string().trim().refine(isNamePart);

/**
 * What the BFF and Core take: a part only when it changes, and at least one. Both are
 * optional for that reason. Neither can be blank, because Core has no way to clear one.
 */
export const profilePatchSchema = z
  .object({ firstName: namePart.optional(), lastName: namePart.optional() })
  .strict()
  .refine((patch) => patch.firstName !== undefined || patch.lastName !== undefined);
export type ProfilePatch = z.infer<typeof profilePatchSchema>;

/** The parts Core holds. Null until someone fills them in. */
export type ProfileNames = { firstName: string | null; lastName: string | null };

export type ProfileFormValues = { firstName: string; lastName: string };

/**
 * The form, checked against what is already saved. A part that was never set may stay
 * empty. One that is saved may change but not be emptied, since Core would refuse it.
 */
export function profileFormSchema(saved: ProfileNames, t: Dictionary) {
  const field = (current: string | null) =>
    z
      .string()
      .trim()
      .superRefine((value, context) => {
        if (value === "") {
          if (current !== null) {
            context.addIssue({ code: "custom", message: t.settings.nameCannotBeEmptied });
          }
        } else if (!isNamePart(value)) {
          context.addIssue({ code: "custom", message: t.settings.nameInvalid });
        }
      });

  return z.object({ firstName: field(saved.firstName), lastName: field(saved.lastName) });
}

/** Only what changed. Null when nothing did, because Core refuses an empty save. */
export function toProfilePatch(
  values: ProfileFormValues,
  saved: ProfileNames,
): ProfilePatch | null {
  const patch: ProfilePatch = {};
  const firstName = values.firstName.trim();
  const lastName = values.lastName.trim();
  if (firstName !== "" && firstName !== saved.firstName) patch.firstName = firstName;
  if (lastName !== "" && lastName !== saved.lastName) patch.lastName = lastName;
  return Object.keys(patch).length > 0 ? patch : null;
}
