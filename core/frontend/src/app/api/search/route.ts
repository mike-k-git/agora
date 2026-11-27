import { withScope } from "@/lib/api/handler";
import { readSearch } from "@/lib/api/reads";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q") ?? "";

  return withScope((viewer) => readSearch(viewer, query));
}
