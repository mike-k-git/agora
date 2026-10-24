import { z } from "zod";

// PostgreSQL text cannot store U+0000. Reject it rather than stripping it or
// allowing a caller-controlled persistence error. Share HTTP/domain validation.
const text = z.string().trim().min(1).refine((value) => !value.includes("\u0000"));
export const motionDraftTitle = text.max(255);
export const motionDraftDescription = text;
