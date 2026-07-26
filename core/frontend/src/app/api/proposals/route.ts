import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import { createProposal, listProposals } from "@/lib/mock/store";

const createProposalSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
});

export async function GET(request: Request) {
  const status =
    new URL(request.url).searchParams.get("status") === "archived" ? "archived" : "open";
  return withSession((viewer) => listProposals(viewer, status));
}

export async function POST(request: Request) {
  return withSession(async (viewer) =>
    createProposal(viewer, await parseBody(request, createProposalSchema)),
  );
}
