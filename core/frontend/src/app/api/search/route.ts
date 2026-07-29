import { withScope } from "@/lib/api/handler";
import { search } from "@/lib/mock/store";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q") ?? "";
  return withScope((viewer) => search(viewer, query));
}
