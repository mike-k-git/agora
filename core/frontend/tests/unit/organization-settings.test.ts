import { test, describe } from "node:test";
import assert from "node:assert/strict";

import type { EstateSummary } from "@/lib/api/types";
import { organizationStatusViewSchema } from "@/lib/schemas/organization-request";
import {
  isDeletionConfirmed,
  organizationSettingsViewSchema,
  toDeletionStatusView,
  toOrganizationDeletionResult,
  toOrganizationSettingsView,
} from "@/lib/schemas/organization-settings";

const summary: EstateSummary = {
  org: { id: "org-a", name: "Harbour Lane 7" },
  address: null,
  scheduledDeletionAt: null,
  units: 3,
  occupiedUnits: 1,
  vacantUnits: 2,
  residents: 1,
  owners: 1,
  tenants: 0,
  pendingInvites: 0,
};

describe("organization settings", () => {
  test("the page reads only what it needs from the building's summary", () => {
    const view = toOrganizationSettingsView(summary);
    assert.deepEqual(view, {
      orgId: "org-a",
      name: "Harbour Lane 7",
      address: null,
      scheduledDeletionAt: null,
    });
    assert.equal(organizationSettingsViewSchema.safeParse(view).success, true);
  });

  test("a building with no deletion under way has no status screen", () => {
    assert.equal(toDeletionStatusView(toOrganizationSettingsView(summary)), null);
  });

  test("a waiting deletion uses the shared status screen", () => {
    const status = toDeletionStatusView(
      toOrganizationSettingsView({ ...summary, scheduledDeletionAt: "2026-12-01T00:00:00.000Z" }),
    );
    assert.deepEqual(status?.lifecycle, {
      kind: "scheduled_deletion",
      effectiveAt: "2026-12-01T00:00:00.000Z",
    });
    assert.equal(organizationStatusViewSchema.safeParse(status).success, true);
  });
});

describe("the answer to a deletion request", () => {
  test("an empty 204 means the building is gone now", () => {
    assert.deepEqual(toOrganizationDeletionResult(undefined), { scheduledDeletionAt: null });
  });

  test("a date means it is waiting", () => {
    assert.deepEqual(
      toOrganizationDeletionResult({ scheduledDeletionAt: "2026-12-01T00:00:00.000Z", extra: 1 }),
      { scheduledDeletionAt: "2026-12-01T00:00:00.000Z" },
    );
  });

  test("any other shape is a broken contract, not a success", () => {
    assert.throws(() => toOrganizationDeletionResult({ ok: true }));
  });
});

describe("confirming a deletion", () => {
  test("needs the building's name", () => {
    assert.equal(isDeletionConfirmed("Harbour Lane 7", "Harbour Lane 7"), true);
    assert.equal(isDeletionConfirmed(" Harbour Lane 7 ", "Harbour Lane 7"), true);
    assert.equal(isDeletionConfirmed("harbour lane 7", "Harbour Lane 7"), false);
    assert.equal(isDeletionConfirmed("", "Harbour Lane 7"), false);
  });

  test("an unnamed building cannot be confirmed by typing nothing", () => {
    assert.equal(isDeletionConfirmed("", ""), false);
  });
});
