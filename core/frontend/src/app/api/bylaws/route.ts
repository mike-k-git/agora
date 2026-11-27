import { withScope } from "@/lib/api/handler";
import { readClauses } from "@/lib/api/reads";

/**
 * The shape every route handler takes: the demo store only when it was asked
 * for, the backend otherwise. Nothing downstream can tell the difference — the
 * client wrapper, the query key and the page are the same either way.
 *
 * The building is never a query parameter. It comes from the session — one
 * building, or every building the current panel covers — and the backend is
 * expected to scope on the same basis.
 */
export async function GET(request: Request) {
  const includeRepealed =
    new URL(request.url).searchParams.get("includeRepealed") === "true";

  return withScope((viewer) => readClauses(viewer, includeRepealed));
}
