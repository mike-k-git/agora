import { z } from "zod";

import type { Dictionary } from "@/lib/i18n";

export const createProposalSchema = (t: Dictionary) =>
  z.object({
    orgId: z.string().min(1, t.organization.errorRequired),
    title: z.string().min(8, t.proposals.errorTitleTooShort),
    body: z.string().min(20, t.proposals.errorBodyTooShort),
  });

export type CreateProposalValues = z.infer<ReturnType<typeof createProposalSchema>>;

export const archiveProposalSchema = (t: Dictionary) =>
  z.object({
    reason: z.string().min(10, t.proposals.errorArchiveReasonTooShort),
  });

export type ArchiveProposalValues = z.infer<ReturnType<typeof archiveProposalSchema>>;
