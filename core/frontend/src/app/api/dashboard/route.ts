import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import type { DashboardSummary } from "@/lib/api/types";
import { proxyJson, upstreamAuth } from "@/lib/api/upstream";
import { getDashboard } from "@/lib/mock/store";

/**
 * One of the two endpoints allowed to span buildings, hence `withScope` rather
 * than `withSession`.
 *
 * The response shape differs by panel — a resident dashboard and an admin one
 * are different types behind `DashboardSummary` — so the backend has to decide
 * which it is returning from the session's panel, not from a parameter.
 */
export async function GET() {
  return withScope(async (viewer) => {
    if (mockDataEnabled()) return getDashboard(viewer);

    return proxyJson<DashboardSummary>("/dashboard", await upstreamAuth(viewer));
  });
}
