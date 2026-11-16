import { z } from "zod";

import type { Dictionary } from "@/lib/i18n";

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
export const emailSchema = (t: Dictionary) =>
  z
    .string()
    .trim()
    .pipe(z.email(t.validation.emailInvalid).max(255, t.validation.emailTooLong));

export const loginSchema = (t: Dictionary) =>
  z.object({
    email: emailSchema(t),
    password: z
      .string()
      .min(1, t.validation.passwordRequired)
      .refine((value) => characterCount(value) >= 8, {
        message: t.validation.passwordTooShort,
      })
      .refine((value) => characterCount(value) <= 128, {
        message: t.validation.passwordTooLong,
      }),
  });

export type LoginInput = z.infer<ReturnType<typeof loginSchema>>;

/**
 * The same length rule as login, but phrased as a requirement rather than as a
 * complaint: on the way in you are being told what to type, not corrected.
 */
const newPasswordSchema = (t: Dictionary) =>
  z
    .string()
    .min(1, t.validation.newPasswordRequired)
    .refine((value) => characterCount(value) >= 8, {
      message: t.validation.newPasswordTooShort,
    })
    .refine((value) => characterCount(value) <= 128, {
      message: t.validation.newPasswordTooLong,
    });

export const registerSchema = (t: Dictionary) =>
  z
    .object({
      email: emailSchema(t),
      password: newPasswordSchema(t),
      passwordConfirmation: z.string().min(1, t.validation.passwordRepeat),
      /**
       * A boolean that must be true, rather than `z.literal(true)`: the box starts
       * unticked, and a literal would make `false` an invalid default value.
       *
       * Checked here and so again in the server action. Which version was
       * accepted is not recorded yet: that is Core's job, in #225.
       */
      acceptLegal: z.boolean().refine((value) => value, {
        message: t.validation.acceptLegal,
      }),
    })
    // Attached to the confirmation field rather than the form, so the message
    // appears under the box the person has to change.
    .refine((values) => values.password === values.passwordConfirmation, {
      message: t.validation.passwordsDiffer,
      path: ["passwordConfirmation"],
    });

export type RegisterInput = z.infer<ReturnType<typeof registerSchema>>;

/**
 * The invitation credential, as it arrives from a link or a paste.
 *
 * 43 characters of unpadded base64url — 32 random bytes, per
 * `INVITE_TOKEN_LENGTH` upstream. Checked here so an obvious typo is caught
 * before a round trip, and no stricter than that: the backend holds the real
 * rule and is the only thing that can say whether a well-formed token exists.
 */
export const claimInviteSchema = (t: Dictionary) =>
  z.object({
    token: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{43}$/, t.validation.inviteCodeInvalid),
  });

export type ClaimInviteInput = z.infer<ReturnType<typeof claimInviteSchema>>;
