import { z } from "zod";

import { parseBody, withSession } from "@/lib/api/handler";
import type { ChatAnswer } from "@/lib/api/types";

const askSchema = z.object({
  question: z.string().min(1),
});

/**
 * Ask Agora runs against a RAG index that lives on the backend. Until that
 * ships, the endpoint answers honestly rather than faking a citation.
 */
export async function POST(request: Request) {
  return withSession(async (): Promise<ChatAnswer> => {
    await parseBody(request, askSchema);
    return {
      answer:
        "Ask Agora is not implemented yet. Once the backend RAG index over the active bylaws and sealed motions is available, answers here will cite the exact clause version or motion they came from.",
      citations: [],
      implemented: false,
    };
  });
}
