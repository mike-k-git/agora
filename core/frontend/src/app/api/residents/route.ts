import { withSession } from "@/lib/api/handler";
import { listUnits } from "@/lib/mock/store";

export async function GET() {
  return withSession((viewer) => listUnits(viewer));
}
