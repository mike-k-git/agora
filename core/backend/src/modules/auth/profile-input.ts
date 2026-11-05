import { z } from "zod";

import { ApplicationError } from "../../errors/application-error";

const namePart = z.string().trim().refine((value) => {
  const length = Array.from(value).length;
  return value.isWellFormed() && !value.includes("\0") && length >= 1 && length <= 255;
}).describe("1 to 255 Unicode code points after trimming; no NUL or malformed Unicode");

export const profilePatchSchema = z.strictObject({
  firstName: namePart.optional(),
  lastName: namePart.optional(),
}).refine((patch) =>
  Object.keys(patch).length > 0 &&
  Object.values(patch).every((value) => value !== undefined),
);

export type ProfilePatch = z.infer<typeof profilePatchSchema>;

export function parseProfilePatch(input: unknown): ProfilePatch {
  const parsed = profilePatchSchema.safeParse(input);
  if (!parsed.success) {
    throw new ApplicationError({
      detail: "The request contains invalid input.",
      statusCode: 400,
    });
  }
  return parsed.data;
}
