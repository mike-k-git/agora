import { withScope } from "@/lib/api/handler";
import { readClause } from "@/lib/api/reads";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ clauseId: string }> },
) {
  const { clauseId } = await params;

  // A clause in another building must come back as 404, not 403 — the
  // backend has to agree, or this leaks which ids exist.
  return withScope((viewer) => readClause(viewer, clauseId));
}
