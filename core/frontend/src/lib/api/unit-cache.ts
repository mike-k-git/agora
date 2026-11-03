import type { QueryClient } from "@tanstack/react-query";

import { queryKeys } from "@/lib/api/client";

/**
 * What goes stale when somebody is seated in, or leaves, a unit.
 *
 * A function of its own so the list of keys can be tested with a real query
 * client: the component that calls it cannot be loaded by the unit tests, and a
 * key that drifts from `queryKeys` fails silently, with a list showing old data.
 */
export function invalidateAfterResidentChange(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  unitId: string,
): void {
  queryClient.invalidateQueries({ queryKey: queryKeys.unit(unitId) });
  queryClient.invalidateQueries({ queryKey: queryKeys.units });
  // The register feeds the roster of every vote, and a change to it is
  // announced to the building, so both the dashboard and the bell go stale.
  queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
  queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
}
