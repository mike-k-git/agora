import { z } from "zod";

import { emailSchema } from "@/lib/auth/schemas";
import { t } from "@/lib/i18n";

/**
 * An invitation is addressed by email, and the same schema validates the form
 * and the request body — one definition, both sides.
 *
 * The role is not here: it comes from the seat the button was under, not from
 * something the person typed.
 */
export const inviteResidentSchema = z.object({
  email: emailSchema,
});

export type InviteResidentValues = z.infer<typeof inviteResidentSchema>;

/**
 * A new unit, as the form holds it and as the handler validates it — one
 * definition, both sides.
 *
 * The bounds are Core's, copied rather than guessed: `trim().min(1).max(255)`
 * on both fields. An empty name is dropped instead of sent, because Core
 * refuses an empty string but accepts the field being absent.
 */
export const createUnitSchema = z.object({
  orgId: z.string().min(1, t.organization.errorRequired),
  number: z
    .string()
    .trim()
    .min(1, "Give the unit a number.")
    .max(255, "Unit numbers are at most 255 characters."),
  name: z
    .string()
    .trim()
    .max(255, "Unit names are at most 255 characters.")
    .optional(),
});

export type CreateUnitValues = z.infer<typeof createUnitSchema>;

/**
 * Renaming a building, or correcting where it is.
 *
 * Both fields are optional and at least one is required, mirroring Core's
 * `updateOrganizationBodySchema`: a `PATCH` that changes nothing is a mistake
 * worth catching here rather than a round trip that answers 400.
 *
 * An address may be cleared and a name may not. Core's column is nullable for
 * both, but a building with no name is one the switcher cannot sort or label,
 * and nothing in the app can produce that state today.
 */
export const updateBuildingSchema = z
  .object({
    // A plain string: `membershipFor` decides whether it names a building of
    // the viewer's own, and Core validates it again.
    orgId: z.string().min(1),
    name: z.string().trim().min(1).max(255).optional(),
    address: z.string().trim().max(255).nullable().optional(),
  })
  .refine((values) => values.name !== undefined || values.address !== undefined, {
    message: "Change a name or an address.",
    path: ["name"],
  });

export type UpdateBuildingValues = z.infer<typeof updateBuildingSchema>;
