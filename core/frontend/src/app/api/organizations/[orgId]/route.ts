import { requestOrganizationDeletion as requestDeletionFromCore } from "@/lib/api/core-residents";
import { mockDataEnabled } from "@/lib/api/data-mode";
import { withScope } from "@/lib/api/handler";
import { upstreamAuth } from "@/lib/api/upstream";
import { membershipFor } from "@/lib/auth/viewer";
import { requestOrganizationDeletion } from "@/lib/mock/store";
import { toOrganizationDeletionResult } from "@/lib/schemas/organization-settings";

/**
 * Asks for a building to be deleted. The rules, and any waiting period, are
 * Core's: this only sends the request and reports what came back.
 */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ orgId: string }> },
) {
  const { orgId } = await params;

  return withScope(async (viewer) => {
    const answer = mockDataEnabled()
      ? requestOrganizationDeletion(viewer, orgId)
      : await requestDeletionFromCore(
          membershipFor(viewer, orgId, "building:delete"),
          await upstreamAuth(viewer),
        );

    return toOrganizationDeletionResult(answer);
  });
}
