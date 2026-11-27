import "server-only";

import type { AuthIdentity } from "@/lib/api/types";
import { authProvider } from "@/lib/auth/provider";
import {
  coreOwnOrganizationRequestsSchema,
  toOrganizationRequestsView,
  type OrganizationRequestsView,
} from "@/lib/schemas/organization-request";

/**
 * The account's own building requests, as the welcome and settings pages show
 * them. One read for the Server Action the browser calls and for the server
 * render of those pages (`src/lib/api/render.ts`).
 */
export async function readOrganizationRequests(
  identity: AuthIdentity,
): Promise<OrganizationRequestsView> {
  const own = await authProvider.listOrganizationRequests(identity);
  return toOrganizationRequestsView(
    own === null ? null : coreOwnOrganizationRequestsSchema.parse(own),
  );
}
