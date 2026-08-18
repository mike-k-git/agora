import { z } from "zod";

import { mockDataEnabled } from "@/lib/api/data-mode";
import { parseBody, withSession } from "@/lib/api/handler";
import type { ChatAnswer } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";

const askSchema = z.object({
  question: z.string().min(1),
});

/**
 * Ask Agora runs against a RAG index that lives on the backend.
 *
 * The demo answer is a refusal, not an invention: an assistant over a rulebook
 * is only worth anything if every claim carries the clause it came from, and a
 * plausible answer with no citation is worse than none. Outside mock mode the
 * question goes upstream like any other request, and says so if nothing serves
 * it yet.
 */
export async function POST(request: Request) {
  return withSession(async (viewer): Promise<ChatAnswer> => {
    const { question } = await parseBody(request, askSchema);
    if (mockDataEnabled()) {
      return {
        answer:
          "Ask Agora is not implemented yet. Once the backend RAG index over the active bylaws and sealed motions is available, answers here will cite the exact clause version or motion they came from.",
        citations: [],
        implemented: false,
      };
    }

    return proxyJson<ChatAnswer>("/chat", {
      ...(await upstreamAuth(viewer)),
      method: "POST",
      body: JSON.stringify({ question }),
    });
  });
}
