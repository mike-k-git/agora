import { withScope } from "@/lib/api/handler";
import { listUnits } from "@/lib/mock/store";

export async function GET() {
  return withScope((viewer) => listUnits(viewer));
}
