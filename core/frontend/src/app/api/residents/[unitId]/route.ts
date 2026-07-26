import { withSession } from "@/lib/api/handler";
import { getUnit } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ unitId: string }> },
) {
  const { unitId } = await params;
  return withSession((viewer) => getUnit(viewer, unitId));
}
