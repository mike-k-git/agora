import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { SearchResult } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { search } from "@/lib/mock/store";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q") ?? "";

  return withScope(async (viewer) => {
    if (mockDataEnabled()) return search(viewer, query);

    return proxyJson<SearchResult[]>(
      `/search?q=${encodeURIComponent(query)}`,
      await upstreamAuth(viewer),
    );
  });
}
