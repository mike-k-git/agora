import { z } from "zod";

/**
 * Assignment is by email, and the same schema validates the request body on the
 * server — one definition, both sides.
 */
export const assignResidentSchema = z.object({
  email: z.email("Enter a valid email address."),
});

export type AssignResidentValues = z.infer<typeof assignResidentSchema>;
