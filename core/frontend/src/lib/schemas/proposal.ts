import { z } from "zod";

export const createProposalSchema = z.object({
  title: z.string().min(8, "Give the proposal a descriptive title."),
  body: z.string().min(20, "Explain the problem and what you would like done."),
});

export type CreateProposalValues = z.infer<typeof createProposalSchema>;

export const archiveProposalSchema = z.object({
  reason: z.string().min(10, "An archive reason of at least 10 characters is required."),
});

export type ArchiveProposalValues = z.infer<typeof archiveProposalSchema>;
