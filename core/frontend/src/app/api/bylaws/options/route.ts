import { withSession } from "@/lib/api/handler";
import { listActiveClauseOptions } from "@/lib/mock/store";

export async function GET() {
  return withSession((viewer) => listActiveClauseOptions(viewer));
}
