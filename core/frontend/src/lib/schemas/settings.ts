import { z } from "zod";

export const updateProfileSchema = z.object({
  name: z
    .string()
    .min(2, "Your display name needs at least two characters.")
    .max(80, "Your display name is too long."),
});

export type UpdateProfileValues = z.infer<typeof updateProfileSchema>;
