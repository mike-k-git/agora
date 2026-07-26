import { withSession } from "@/lib/api/handler";
import { getClause } from "@/lib/mock/store";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ clauseId: string }> },
) {
  const { clauseId } = await params;
  return withSession((viewer) => getClause(viewer, clauseId));
}
