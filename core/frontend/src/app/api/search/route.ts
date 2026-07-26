import { withSession } from "@/lib/api/handler";
import { search } from "@/lib/mock/store";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q") ?? "";
  return withSession((viewer) => search(viewer, query));
}
