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

/**
 * The address the way Core reads it: trimmed first, so a space from a paste is not an
 * error, and at most 255 characters. Core also lowercases it, which needs nothing here.
 */
export const emailSchema = z
  .string()
  .trim()
  .pipe(
    z
      .email("Enter a valid email address.")
      .max(255, "Email addresses are at most 255 characters."),
  );

export const loginSchema = z.object({
  email: emailSchema,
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

/**
 * The same length rule as login, but phrased as a requirement rather than as a
 * complaint: on the way in you are being told what to type, not corrected.
 */
const newPasswordSchema = z
  .string()
  .min(1, "Choose a password.")
  .refine((value) => characterCount(value) >= 8, {
    message: "Use at least 8 characters.",
  })
  .refine((value) => characterCount(value) <= 128, {
    message: "Use at most 128 characters.",
  });

export const registerSchema = z
  .object({
    email: emailSchema,
    password: newPasswordSchema,
    passwordConfirmation: z.string().min(1, "Repeat your password."),
    /**
     * Optional, and an empty string means "not given" — the field starts empty
     * and a form cannot report absence any other way.
     *
     * No `.transform()` here on purpose: it would make the schema's input type
     * differ from its output type, and react-hook-form types the form against
     * the input while the resolver produces the output. Normalising in
     * `actions.ts` keeps the two the same shape.
     */
    inviteCode: z.string().trim().max(64, "That code is too long.").optional(),
    /**
     * A boolean that must be true, rather than `z.literal(true)`: the box starts
     * unticked, and a literal would make `false` an invalid default value.
     *
     * Checked here and so again in the server action. Which version was
     * accepted is not recorded yet: that is Core's job, in #225.
     */
    acceptLegal: z.boolean().refine((value) => value, {
      message: "Accept the Terms of Service and the Privacy Policy to continue.",
    }),
  })
  // Attached to the confirmation field rather than the form, so the message
  // appears under the box the person has to change.
  .refine((values) => values.password === values.passwordConfirmation, {
    message: "The two passwords do not match.",
    path: ["passwordConfirmation"],
  });

export type RegisterInput = z.infer<typeof registerSchema>;

/**
 * The invitation credential, as it arrives from a link or a paste.
 *
 * 43 characters of unpadded base64url — 32 random bytes, per
 * `INVITE_TOKEN_LENGTH` upstream. Checked here so an obvious typo is caught
 * before a round trip, and no stricter than that: the backend holds the real
 * rule and is the only thing that can say whether a well-formed token exists.
 */
export const claimInviteSchema = z.object({
  token: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{43}$/, "That does not look like an invitation code."),
});

export type ClaimInviteInput = z.infer<typeof claimInviteSchema>;
