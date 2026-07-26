import { withSession } from "@/lib/api/handler";
import { getDashboard } from "@/lib/mock/store";

export async function GET() {
  return withSession((viewer) => getDashboard(viewer));
}
