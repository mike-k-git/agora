import { withSession } from "@/lib/api/handler";
import { listClauses } from "@/lib/mock/store";

export async function GET(request: Request) {
  const includeRepealed =
    new URL(request.url).searchParams.get("includeRepealed") === "true";
  return withSession((viewer) => listClauses(viewer, includeRepealed));
}
