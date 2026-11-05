import { z } from "zod";

import type { Dictionary } from "@/lib/i18n";

/**
 * What the delete-account dialog asks for. Only that it is not empty: whether it
 * is the right password is Core's to say, and a rule here could only disagree.
 */
export const accountErasureFormSchema = (t: Dictionary) =>
  z.object({
    /** Required: Core erases only on the current password (RFC D11). */
    password: z.string().min(1, t.settings.deletePasswordRequired),
  });

export type AccountErasureFormValues = z.infer<ReturnType<typeof accountErasureFormSchema>>;
