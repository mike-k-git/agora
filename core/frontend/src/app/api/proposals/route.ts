import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withScope } from "@/lib/api/handler";
import { readProposals } from "@/lib/api/reads";
import type { Proposal } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { createProposal } from "@/lib/mock/store";

const createProposalSchema = z.object({
  orgId: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
});

export async function GET(request: Request) {
  const status =
    new URL(request.url).searchParams.get("status") === "archived" ? "archived" : "open";

  return withScope((viewer) => readProposals(viewer, status));
}

export async function POST(request: Request) {
  return withScope(async (viewer) => {
    const input = await parseBody(request, createProposalSchema);
    if (mockDataEnabled()) return createProposal(viewer, input);

    return proxyJson<Proposal>("/proposals", {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify(input),
    });
  });
}
