import { z } from "zod";

import { t } from "@/lib/i18n";

/**
 * Assignment is by email, and the same schema validates the request body on the
 * server — one definition, both sides.
 */
export const assignResidentSchema = z.object({
  email: z.email("Enter a valid email address."),
});

export type AssignResidentValues = z.infer<typeof assignResidentSchema>;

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
