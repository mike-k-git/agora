import { z } from "zod";

import { parseBody, withScope } from "@/lib/api/handler";
import { createProposal, listProposals } from "@/lib/mock/store";

const createProposalSchema = z.object({
  orgId: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
});

export async function GET(request: Request) {
  const status =
    new URL(request.url).searchParams.get("status") === "archived" ? "archived" : "open";
  return withScope((viewer) => listProposals(viewer, status));
}

export async function POST(request: Request) {
  return withScope(async (viewer) =>
    createProposal(viewer, await parseBody(request, createProposalSchema)),
  );
}
