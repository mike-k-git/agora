import { withSession } from "@/lib/api/handler";
import { getAdminOverview } from "@/lib/mock/store";

export async function GET() {
  return withSession((viewer) => getAdminOverview(viewer));
}
