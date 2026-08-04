import { z } from "zod";

/**
 * Lives outside `actions.ts` because a `"use server"` module may only export
 * async functions — a schema object exported from there is a build error.
 */

/**
 * The length rule the Core backend enforces: 8 to 128 characters, counted in
 * code points rather than UTF-16 units, and never trimmed or normalised.
 *
 * `.length` on a string would disagree with the backend for anything outside
 * the basic plane — an eight-emoji password measures sixteen here and eight
 * there — and the person would be refused by the server after passing the
 * form. `Array.from` counts what the backend counts.
 */
function characterCount(password: string): number {
  return Array.from(password).length;
}

export const loginSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z
    .string()
    .min(1, "Enter your password.")
    .refine((value) => characterCount(value) >= 8, {
      message: "Passwords are at least 8 characters.",
    })
    .refine((value) => characterCount(value) <= 128, {
      message: "Passwords are at most 128 characters.",
    }),
});

export type LoginInput = z.infer<typeof loginSchema>;
