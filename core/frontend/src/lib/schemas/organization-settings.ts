import { z } from "zod";

import type { EstateSummary } from "@/lib/api/types";
import type { OrganizationStatusView } from "@/lib/schemas/organization-request";

/** What the organization settings page reads. */
export const organizationSettingsViewSchema = z.object({
  /** Required: names the building in every write from this page. */
  orgId: z.string(),
  /** Required: edited here, and what a deletion must be confirmed against. */
  name: z.string(),
  /** Optional: a building may have no address. */
  address: z.string().nullable(),
  /** Optional: set only while a deletion is under way. */
  scheduledDeletionAt: z.string().nullable(),
});

export type OrganizationSettingsView = z.infer<typeof organizationSettingsViewSchema>;

export function toOrganizationSettingsView(
  summary: EstateSummary,
): OrganizationSettingsView {
  return {
    orgId: summary.org.id,
    name: summary.org.name,
    address: summary.address,
    scheduledDeletionAt: summary.scheduledDeletionAt,
  };
}

/** The shared status screen for a building on its way out, or null if it is not. */
export function toDeletionStatusView(
  view: OrganizationSettingsView,
): OrganizationStatusView | null {
  if (view.scheduledDeletionAt === null) return null;

  return {
    id: view.orgId,
    name: view.name,
    address: view.address,
    lifecycle: { kind: "scheduled_deletion", effectiveAt: view.scheduledDeletionAt },
    submittedAt: null,
  };
}

/**
 * PROPOSED answer of `DELETE /organizations/:id`: a date when Core waits before
 * deleting, and an empty 204 when it deletes at once. Either rule works here, so
 * Core can choose without a frontend release.
 */
export const coreOrganizationDeletionSchema = z.object({
  scheduledDeletionAt: z.string().nullable(),
});

export type OrganizationDeletionResult = z.infer<typeof coreOrganizationDeletionSchema>;

export function toOrganizationDeletionResult(body: unknown): OrganizationDeletionResult {
  if (body === undefined || body === null) return { scheduledDeletionAt: null };
  return coreOrganizationDeletionSchema.parse(body);
}

/** The name typed in the dialog has to be the building's, as GitHub asks. */
export function isDeletionConfirmed(typed: string, name: string): boolean {
  return name.length > 0 && typed.trim() === name.trim();
}
