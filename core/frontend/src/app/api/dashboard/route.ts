import { withScope } from "@/lib/api/handler";
import { getDashboard } from "@/lib/mock/store";

/**
 * One of the two endpoints allowed to span buildings, hence `withScope` rather
 * than `withSession`.
 */
export async function GET() {
  return withScope((viewer) => getDashboard(viewer));
}
