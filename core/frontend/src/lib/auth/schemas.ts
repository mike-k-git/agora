import { z } from "zod";

/**
 * Lives outside `actions.ts` because a `"use server"` module may only export
 * async functions — a schema object exported from there is a build error.
 */
export const loginSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

export type LoginInput = z.infer<typeof loginSchema>;
